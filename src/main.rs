use clap::{Parser, Subcommand};
use planner::{auth, db::Database, registry, server::Service};
use serde_json::{Value, json};
use std::{
    io::{Read, Write},
    net::SocketAddr,
    path::PathBuf,
};
use tokio::net::TcpListener;

#[derive(Parser)]
#[command(version, about = "Personal lists, tasks and calendar")]
struct Options {
    #[arg(
        long,
        global = true,
        env = "PLANNER_DATABASE",
        default_value = "data/planner.sqlite"
    )]
    database: PathBuf,
    #[command(subcommand)]
    command: Command,
}
#[derive(Subcommand)]
enum Command {
    /// Start the owner service and open the database, initializing if necessary.
    Serve {
        #[arg(long, env = "PLANNER_LISTEN", default_value = "127.0.0.1:4180")]
        listen: SocketAddr,
        /// Optional public origin, required for DNS names other than localhost.
        #[arg(long, env = "PLANNER_ORIGIN")]
        origin: Option<String>,
        /// IANA time zone for a new database. Later changes use Settings.
        #[arg(long, default_value = "UTC")]
        zone: chrono_tz::Tz,
    },
    /// Issue a fresh five-minute single-use pairing code, replacing any unused code.
    Pair,
    /// Write a consistent SQLite backup. Destination must not exist.
    Backup { destination: PathBuf },
    /// Restore into a new database. Re-pair clients afterwards.
    Restore { source: PathBuf },
    /// Print the complete versioned operation catalog with both JSON Schemas.
    Schema,
    /// Discover tools granted to the agent in PLANNER_TOKEN.
    Tools {
        #[arg(long, env = "PLANNER_URL", default_value = "http://127.0.0.1:4180")]
        url: String,
    },
    /// Invoke an operation as an agent. Pass '-' as arguments to read JSON from stdin.
    Call {
        name: String,
        #[arg(default_value = "{}")]
        arguments: String,
        #[arg(long, env = "PLANNER_URL", default_value = "http://127.0.0.1:4180")]
        url: String,
    },
}
type Failure = Box<dyn std::error::Error>;
#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "warn".into()),
        )
        .init();
    if let Err(e) = run(Options::parse()).await {
        eprintln!("Planner: {e}");
        std::process::exit(1)
    }
}
async fn request(url: String, call: Option<(String, String)>) -> Result<(), Failure> {
    let token =
        std::env::var("PLANNER_TOKEN").map_err(|_| "Set PLANNER_TOKEN to an agent credential")?;
    let base = url::Url::parse(&url)?;
    let http = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(60))
        .build()?;
    let request = if let Some((name, mut text)) = call {
        let t = registry::tool(&name)?;
        if text == "-" {
            text.clear();
            std::io::stdin().read_to_string(&mut text)?;
        }
        let mut args: Value = serde_json::from_str(&text)?;
        if !matches!(t.kind, "read" | "selection") && args.get("operation_id").is_none() {
            let id = uuid::Uuid::new_v4();
            eprintln!("operation_id {id}");
            args.as_object_mut()
                .ok_or("Expected a JSON object")?
                .insert("operation_id".to_owned(), json!(id));
        }
        http.post(base.join(&format!("/api/ops/{name}"))?)
            .json(&args)
    } else {
        http.get(base.join("/api/tools")?)
    };
    let response = request.bearer_auth(token).send().await?;
    let status = response.status();
    println!("{}", response.text().await?);
    if !status.is_success() {
        return Err(status.to_string().into());
    }
    Ok(())
}
async fn run(o: Options) -> Result<(), Failure> {
    match o.command {
        Command::Schema => println!(
            "{}",
            serde_json::to_string_pretty(
                &json!({"version":registry::CATALOG_VERSION,"tools":registry::tools()})
            )?
        ),
        Command::Call {
            url,
            name,
            arguments,
        } => request(url, Some((name, arguments))).await?,
        Command::Tools { url } => request(url, None).await?,
        Command::Serve {
            listen,
            origin,
            zone,
        } => {
            let socket = TcpListener::bind(listen).await?;
            let db = Database::open(&o.database, zone).await?;
            let addr = socket.local_addr()?;
            let app = Service::new(db.clone(), addr, origin.as_deref())?.router();
            let mut tx = db.write().await?;
            let count: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM devices WHERE kind='device' AND revoked IS NULL",
            )
            .fetch_one(&mut *tx)
            .await?;
            if count == 0 {
                let code = auth::issue(&mut tx).await?;
                tx.commit().await?;
                println!("Pairing code {} (expires {})", code.code, code.expires);
            } else {
                tx.commit().await?
            }
            println!(
                "Listening on {}",
                origin.unwrap_or_else(|| format!("http://{addr}"))
            );
            std::io::stdout().flush()?;
            axum::serve(socket, app).await?;
        }
        Command::Pair | Command::Backup { .. } => {
            if !o.database.is_file() {
                return Err("No Planner database. Run planner serve first.".into());
            }
            let db =
                Database::maintenance(&o.database, matches!(o.command, Command::Backup { .. }))
                    .await?;
            if let Command::Backup { destination } = o.command {
                db.backup(&destination).await?;
                println!("Backed up to {}", destination.display());
            } else {
                let mut tx = db.write().await?;
                let code = auth::issue(&mut tx).await?;
                tx.commit().await?;
                println!("Pairing code {} (expires {})", code.code, code.expires);
            }
            db.pool.close().await;
        }
        Command::Restore { source } => {
            if !source.is_file() {
                return Err("No backup at this path".into());
            }
            Database::restore(&source, &o.database).await?;
            println!(
                "Restored {}. Pair devices and create new agent credentials.",
                o.database.display()
            );
        }
    }
    Ok(())
}
