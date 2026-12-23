//! Decide if two links are the same address. The Android share editor applies
//! the same rule in web/src/links.ts, using the browser's URL parser.
use crate::model::{Error, Result};
use url::Url;

pub fn web_link(value: &str) -> bool {
    !value.chars().any(|c| c.is_whitespace() || c.is_control())
        && value.split_once("://").is_some_and(|(scheme, _)| {
            scheme.eq_ignore_ascii_case("https") || scheme.eq_ignore_ascii_case("http")
        })
        && Url::parse(value).is_ok_and(|url| url.has_host())
}

pub struct Link {
    text: String,
    address: Option<Url>,
}

impl Link {
    pub fn parse(value: &str) -> Result<Self> {
        let text = value.trim();
        if !web_link(text) {
            return Err(Error::invalid(
                "Use a complete web address starting with https:// or http://.",
            ));
        }
        Ok(Self {
            text: text.into(),
            address: Url::parse(text).ok(),
        })
    }

    /// Never ignore a query or fragment. They often select a different page.
    pub fn matches(&self, value: &str) -> bool {
        value == self.text
            || !value.is_empty() && self.address.is_some() && Url::parse(value).ok() == self.address
    }
}

#[cfg(test)]
mod tests {
    use super::Link;

    #[test]
    fn only_spellings_of_the_same_address_match() {
        let link = Link::parse(" https://Example.test:443 ").unwrap();
        for same in ["https://example.test", "HTTPS://EXAMPLE.TEST/"] {
            assert!(link.matches(same), "{same}");
        }
        let link = Link::parse("https://example.test/Read?a=1&b=2#top").unwrap();
        assert!(link.matches("https://EXAMPLE.test/Read?a=1&b=2#top"));
        for other in [
            "",
            "http://example.test/Read?a=1&b=2#top",
            "https://www.example.test/Read?a=1&b=2#top",
            "https://example.test/read?a=1&b=2#top",
            "https://example.test/Read/?a=1&b=2#top",
            "https://example.test/Read?b=2&a=1#top",
            "https://example.test/Read?a=1&b=2",
            "https://example.test/Read?a=1&b=2#end",
        ] {
            assert!(!link.matches(other), "{other}");
        }
        for invalid in ["", "example.test", "ftp://example.test", "https://a b"] {
            assert_eq!(Link::parse(invalid).err().unwrap().code, "invalid_input");
        }
    }
}
