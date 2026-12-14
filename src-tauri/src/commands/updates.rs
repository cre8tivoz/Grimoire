use super::*;
use reqwest::StatusCode;
use serde::Deserialize;
use std::cmp::Ordering;
use std::time::Duration;
use tauri_plugin_opener::OpenerExt;

/// The only release source this build checks. It lists releases instead of
/// asking for `latest`, because every Grimoire release is a prerelease until
/// 1.0 and GitHub leaves prereleases out of `latest`. The check runs only when
/// the writer presses the button; there is no polling.
const RELEASES_URL: &str = "https://api.github.com/repos/cre8tivoz/Grimoire/releases?per_page=30";
const RELEASE_PAGE_PREFIX: &str = "https://github.com/cre8tivoz/Grimoire/releases/";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Deserialize)]
struct GitHubRelease {
    tag_name: String,
    html_url: String,
}

/// One item from the release list. Drafts are skipped; prereleases count.
#[derive(Debug, Deserialize)]
struct GitHubReleaseListing {
    tag_name: String,
    html_url: String,
    #[serde(default)]
    draft: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Version {
    major: u64,
    minor: u64,
    patch: u64,
    /// `Some` for a prerelease such as `1.0.0-beta.1`.
    prerelease: Option<String>,
}

fn trim_v(value: &str) -> &str {
    value
        .strip_prefix('v')
        .or_else(|| value.strip_prefix('V'))
        .unwrap_or(value)
}

/// Read `v1.2.3`, `1.2.3`, or `1.2.3-beta.1`. Build metadata after `+` is
/// ignored for comparison.
fn parse_version(value: &str) -> CommandResult<Version> {
    let trimmed = value.trim();
    let without_v = trim_v(trimmed);
    let without_build = without_v.split('+').next().unwrap_or(without_v);
    let (core, prerelease) = match without_build.split_once('-') {
        Some((core, pre)) => (core, Some(pre.to_string())),
        None => (without_build, None),
    };
    let parts: Vec<&str> = core.split('.').collect();
    if parts.len() != 3 {
        return Err(format!(
            "Grimoire cannot read the version \"{value}\". It expects MAJOR.MINOR.PATCH."
        ));
    }
    let mut numbers = [0u64; 3];
    for (index, part) in parts.iter().enumerate() {
        if part.is_empty() || !part.chars().all(|character| character.is_ascii_digit()) {
            return Err(format!(
                "Grimoire cannot read the version \"{value}\". It expects MAJOR.MINOR.PATCH."
            ));
        }
        numbers[index] = part
            .parse()
            .map_err(|_| format!("Grimoire cannot read the version \"{value}\"."))?;
    }
    Ok(Version {
        major: numbers[0],
        minor: numbers[1],
        patch: numbers[2],
        prerelease,
    })
}

/// True when the left prerelease sorts after the right one, using the semver
/// rule that numbers sort before words and a longer set wins after a tie.
fn prerelease_is_newer(left: &str, right: &str) -> bool {
    let left_parts: Vec<&str> = left.split('.').collect();
    let right_parts: Vec<&str> = right.split('.').collect();
    for (left_part, right_part) in left_parts.iter().zip(right_parts.iter()) {
        match (left_part.parse::<u64>(), right_part.parse::<u64>()) {
            (Ok(left_number), Ok(right_number)) => {
                if left_number != right_number {
                    return left_number > right_number;
                }
            }
            (Ok(_), Err(_)) => return false,
            (Err(_), Ok(_)) => return true,
            (Err(_), Err(_)) => {
                if left_part != right_part {
                    return left_part > right_part;
                }
            }
        }
    }
    left_parts.len() > right_parts.len()
}

fn version_is_newer(latest: &Version, current: &Version) -> bool {
    match (latest.major, latest.minor, latest.patch).cmp(&(
        current.major,
        current.minor,
        current.patch,
    )) {
        Ordering::Greater => true,
        Ordering::Less => false,
        Ordering::Equal => match (&latest.prerelease, &current.prerelease) {
            (None, None) => false,
            // A stable release is newer than a prerelease of the same version.
            (None, Some(_)) => true,
            (Some(_), None) => false,
            (Some(latest_pre), Some(current_pre)) => prerelease_is_newer(latest_pre, current_pre),
        },
    }
}

fn release_is_newer(latest_tag: &str, current: &str) -> CommandResult<bool> {
    Ok(version_is_newer(
        &parse_version(latest_tag)?,
        &parse_version(current)?,
    ))
}

fn display_version(tag: &str) -> &str {
    trim_v(tag)
}

fn is_release_page(url: &str) -> bool {
    let Some(tag) = url
        .strip_prefix(RELEASE_PAGE_PREFIX)
        .and_then(|rest| rest.strip_prefix("tag/"))
    else {
        return false;
    };
    if tag.is_empty()
        || tag.contains("..")
        || tag.chars().any(|character| character.is_whitespace())
    {
        return false;
    }
    // A browser would decode these before it resolves the path. Reject them so
    // a caller cannot move the destination outside the release tag route.
    let lowered = tag.to_ascii_lowercase();
    if lowered.contains("%2e") || lowered.contains("%2f") || lowered.contains("%5c") {
        return false;
    }
    if tag
        .split('/')
        .any(|segment| segment.is_empty() || segment == "." || segment == "..")
    {
        return false;
    }
    let bytes = tag.as_bytes();
    let mut index = 0;
    while index < bytes.len() {
        let byte = bytes[index];
        if byte == b'%' {
            if index + 2 >= bytes.len()
                || !bytes[index + 1].is_ascii_hexdigit()
                || !bytes[index + 2].is_ascii_hexdigit()
            {
                return false;
            }
            index += 3;
            continue;
        }
        let allowed = byte.is_ascii_alphanumeric()
            || matches!(
                byte,
                b'-' | b'.'
                    | b'_'
                    | b'~'
                    | b'!'
                    | b'$'
                    | b'&'
                    | b'\''
                    | b'('
                    | b')'
                    | b'*'
                    | b'+'
                    | b','
                    | b';'
                    | b'='
                    | b':'
                    | b'@'
                    | b'/'
            );
        if !allowed {
            return false;
        }
        index += 1;
    }
    true
}

fn rate_limit_message(status: StatusCode, remaining: Option<&str>) -> Option<&'static str> {
    if status == StatusCode::TOO_MANY_REQUESTS {
        return Some("GitHub is limiting update checks right now. Try again later.");
    }
    if status == StatusCode::FORBIDDEN {
        return Some(if remaining == Some("0") {
            "GitHub is limiting update checks right now. Try again later."
        } else {
            "GitHub refused the update check. Try again later."
        });
    }
    None
}

/// The newest published release by version. Drafts and tags that are not
/// MAJOR.MINOR.PATCH are skipped, so a stray tag cannot break the check.
fn newest_release(list: Vec<GitHubReleaseListing>) -> Option<GitHubRelease> {
    let mut best: Option<(Version, GitHubRelease)> = None;
    for item in list.into_iter().filter(|item| !item.draft) {
        let Ok(version) = parse_version(&item.tag_name) else {
            continue;
        };
        let candidate = GitHubRelease {
            tag_name: item.tag_name,
            html_url: item.html_url,
        };
        match &best {
            Some((best_version, _)) if !version_is_newer(&version, best_version) => {}
            _ => best = Some((version, candidate)),
        }
    }
    best.map(|(_, release)| release)
}

fn update_from_release(current: &str, release: GitHubRelease) -> CommandResult<UpdateCheckResult> {
    if !is_release_page(&release.html_url) {
        return Err("GitHub returned a release link Grimoire cannot open.".to_string());
    }
    Ok(UpdateCheckResult {
        current_version: current.to_string(),
        latest_version: display_version(&release.tag_name).to_string(),
        release_url: release.html_url,
        update_available: release_is_newer(&release.tag_name, current)?,
    })
}

#[tauri::command]
pub fn app_version() -> String {
    APP_VERSION.to_string()
}

#[tauri::command]
pub async fn check_for_updates() -> CommandResult<UpdateCheckResult> {
    let current = APP_VERSION;
    let client = reqwest::Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .build()
        .map_err(|error| format!("Could not start the update check: {error}"))?;
    let response = client
        .get(RELEASES_URL)
        .header(reqwest::header::USER_AGENT, format!("Grimoire/{current}"))
        .header(reqwest::header::ACCEPT, "application/vnd.github+json")
        .send()
        .await
        .map_err(|error| {
            if error.is_timeout() {
                "The update check took too long. Check your connection and try again.".to_string()
            } else {
                "Could not reach GitHub. Check your internet connection and try again.".to_string()
            }
        })?;

    let status = response.status();
    let remaining = response
        .headers()
        .get("x-ratelimit-remaining")
        .and_then(|value| value.to_str().ok());
    if let Some(message) = rate_limit_message(status, remaining) {
        return Err(message.to_string());
    }
    if status == StatusCode::NOT_FOUND {
        return Err("No published release was found.".to_string());
    }
    if !status.is_success() {
        return Err(format!(
            "GitHub could not answer the update check (HTTP {}).",
            status.as_u16()
        ));
    }

    let releases = response
        .json::<Vec<GitHubReleaseListing>>()
        .await
        .map_err(|_| "GitHub returned an update response Grimoire cannot read.".to_string())?;
    let release =
        newest_release(releases).ok_or_else(|| "No published release was found.".to_string())?;
    update_from_release(current, release)
}

#[tauri::command]
pub fn open_release_page(app: tauri::AppHandle, url: String) -> CommandResult<()> {
    if !is_release_page(&url) {
        return Err("That link is not a Grimoire release page.".to_string());
    }
    app.opener()
        .open_url(&url, None::<&str>)
        .map_err(|error| format!("Could not open the release page: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn release(tag: &str) -> GitHubRelease {
        GitHubRelease {
            tag_name: tag.to_string(),
            html_url: format!("https://github.com/cre8tivoz/Grimoire/releases/tag/{tag}"),
        }
    }

    #[test]
    fn parses_prefixed_and_plain_versions() {
        assert_eq!(
            parse_version("v1.2.3").unwrap(),
            parse_version("1.2.3").unwrap()
        );
        assert_eq!(
            parse_version("1.2.3-beta.1").unwrap().prerelease.as_deref(),
            Some("beta.1")
        );
        assert!(parse_version("1.2").is_err());
        assert!(parse_version("vabc").is_err());
    }

    #[test]
    fn compares_versions() {
        assert!(version_is_newer(
            &parse_version("1.2.0").unwrap(),
            &parse_version("1.1.9").unwrap()
        ));
        assert!(!version_is_newer(
            &parse_version("1.0.0").unwrap(),
            &parse_version("1.0.0").unwrap()
        ));
        assert!(!version_is_newer(
            &parse_version("0.9.9").unwrap(),
            &parse_version("1.0.0").unwrap()
        ));
        assert!(version_is_newer(
            &parse_version("1.0.0").unwrap(),
            &parse_version("1.0.0-beta.1").unwrap()
        ));
        assert!(!version_is_newer(
            &parse_version("1.0.0-beta.1").unwrap(),
            &parse_version("1.0.0").unwrap()
        ));
        assert!(version_is_newer(
            &parse_version("1.0.0-beta.2").unwrap(),
            &parse_version("1.0.0-beta.1").unwrap()
        ));
        assert!(!version_is_newer(
            &parse_version("1.0.0+build.2").unwrap(),
            &parse_version("1.0.0").unwrap()
        ));
    }

    #[test]
    fn picks_the_newest_published_release_and_skips_drafts() {
        let list = vec![
            GitHubReleaseListing {
                tag_name: "v0.3.0".to_string(),
                html_url: "https://github.com/cre8tivoz/Grimoire/releases/tag/v0.3.0".to_string(),
                draft: false,
            },
            GitHubReleaseListing {
                tag_name: "v0.4.0-beta.1".to_string(),
                html_url: "https://github.com/cre8tivoz/Grimoire/releases/tag/v0.4.0-beta.1"
                    .to_string(),
                draft: false,
            },
            GitHubReleaseListing {
                tag_name: "v0.9.0".to_string(),
                html_url: "https://github.com/cre8tivoz/Grimoire/releases/tag/v0.9.0".to_string(),
                draft: true,
            },
        ];
        let newest = newest_release(list).unwrap();
        assert_eq!(newest.tag_name, "v0.4.0-beta.1");
    }

    #[test]
    fn reports_a_newer_release() {
        let result = update_from_release("1.0.0", release("v1.2.0")).unwrap();
        assert_eq!(result.current_version, "1.0.0");
        assert_eq!(result.latest_version, "1.2.0");
        assert_eq!(
            result.release_url,
            "https://github.com/cre8tivoz/Grimoire/releases/tag/v1.2.0"
        );
        assert!(result.update_available);
    }

    #[test]
    fn reports_an_up_to_date_release() {
        let result = update_from_release("1.0.0", release("v1.0.0")).unwrap();
        assert!(!result.update_available);
    }

    #[test]
    fn ignores_an_older_release() {
        let result = update_from_release("1.2.0", release("v1.0.0")).unwrap();
        assert!(!result.update_available);
    }

    #[test]
    fn rejects_an_unreadable_release_tag() {
        assert!(update_from_release("1.0.0", release("nightly")).is_err());
    }

    #[test]
    fn accepts_a_release_tag_with_build_metadata() {
        let result = update_from_release("1.0.0", release("v1.2.0+build.2")).unwrap();
        assert_eq!(result.latest_version, "1.2.0+build.2");
        assert!(result.update_available);
        assert!(is_release_page(
            "https://github.com/cre8tivoz/Grimoire/releases/tag/v1.2.0%2Bbuild.2"
        ));
    }

    #[test]
    fn release_links_are_limited_to_this_repository() {
        assert!(is_release_page(
            "https://github.com/cre8tivoz/Grimoire/releases/tag/v1.0.0"
        ));
        assert!(is_release_page(
            "https://github.com/cre8tivoz/Grimoire/releases/tag/v1.2.0+build.2"
        ));
        assert!(!is_release_page("https://example.com/releases/tag/v1.0.0"));
        assert!(!is_release_page(
            "https://github.com/cre8tivoz/Grimoire/releases/../../other"
        ));
        assert!(!is_release_page(
            "https://github.com/cre8tivoz/Grimoire/releases/tag/v1.0.0%ZZ"
        ));
        assert!(!is_release_page(
            "https://github.com/cre8tivoz/Grimoire/releases/tag/v1.0.0%2E%2E/other"
        ));
        assert!(!is_release_page(
            "https://github.com/cre8tivoz/Grimoire/releases/tag/v1.0.0%2f..%2fother"
        ));
        assert!(!is_release_page(
            "https://github.com/cre8tivoz/Grimoire/releases/tag/v1.0.0/../other"
        ));
    }

    #[test]
    fn classifies_rate_limit_responses() {
        assert_eq!(
            rate_limit_message(StatusCode::TOO_MANY_REQUESTS, None),
            Some("GitHub is limiting update checks right now. Try again later.")
        );
        assert_eq!(
            rate_limit_message(StatusCode::FORBIDDEN, Some("0")),
            Some("GitHub is limiting update checks right now. Try again later.")
        );
        assert_eq!(
            rate_limit_message(StatusCode::FORBIDDEN, Some("42")),
            Some("GitHub refused the update check. Try again later.")
        );
        assert_eq!(rate_limit_message(StatusCode::NOT_FOUND, None), None);
    }

    #[test]
    fn app_version_matches_package_json() {
        let package: serde_json::Value =
            serde_json::from_str(include_str!("../../../package.json")).unwrap();
        assert_eq!(
            package["version"].as_str(),
            Some(crate::commands::APP_VERSION)
        );
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
        assert_eq!(
            config["version"].as_str(),
            Some(crate::commands::APP_VERSION)
        );
    }
}
