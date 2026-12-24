use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

/// The last value `timestamp_nanos` returned. The system clock alone is not
/// unique: Windows can give the same value to two threads at once.
static LAST_NANOS: Mutex<u128> = Mutex::new(0);

/// Current Unix timestamp as a string.
pub fn timestamp() -> String {
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or_default();
    seconds.to_string()
}

/// Current Unix timestamp in nanoseconds (for unique IDs).
///
/// Each call in one process returns a larger value than the call before, so
/// two parallel calls never get the same number, even when the system clock
/// has a coarse step (Windows). Temp file names and test folders stay unique.
pub fn timestamp_nanos() -> u128 {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or_default();
    let mut last = LAST_NANOS.lock().unwrap_or_else(|error| error.into_inner());
    let next = if now > *last {
        now
    } else {
        last.saturating_add(1)
    };
    *last = next;
    next
}

/// Count words in a text string.
pub fn count_words(text: &str) -> usize {
    text.split_whitespace().count()
}

/// Normalize text: strip CRLF, collapse excess blank lines, trim.
pub fn normalize_text(text: &str) -> String {
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let mut blank_lines = 0;
    let mut lines = Vec::new();
    for line in normalized.lines() {
        let trimmed_end = line.trim_end();
        if trimmed_end.trim().is_empty() {
            blank_lines += 1;
            if blank_lines <= 2 {
                lines.push(String::new());
            }
        } else {
            blank_lines = 0;
            lines.push(trimmed_end.to_string());
        }
    }

    lines.join("\n").trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timestamp_nanos_is_unique_across_threads() {
        let handles: Vec<_> = (0..8)
            .map(|_| {
                std::thread::spawn(|| (0..100).map(|_| timestamp_nanos()).collect::<Vec<u128>>())
            })
            .collect();
        let mut values: Vec<u128> = handles
            .into_iter()
            .flat_map(|handle| handle.join().unwrap())
            .collect();
        let total = values.len();
        values.sort_unstable();
        values.dedup();
        assert_eq!(values.len(), total, "every call must return a new value");
    }

    #[test]
    fn normalize_text_trims_crlf_and_extra_blank_lines() {
        assert_eq!(
            normalize_text(" hello \r\n\r\n\r\nworld  "),
            "hello\n\n\nworld"
        );
    }
}
