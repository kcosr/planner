fn main() {
    println!("cargo:rerun-if-changed=web/dist");
    println!("cargo:rerun-if-changed=migrations");
    println!("cargo:rustc-check-cfg=cfg(web_ready)");
    if std::path::Path::new("web/dist/index.html").exists() {
        println!("cargo:rustc-cfg=web_ready");
    }
}
