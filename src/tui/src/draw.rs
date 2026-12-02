//! Cell-grid drawing and text-fitting helpers over [`ratatui::buffer::Buffer`].

use ratatui::buffer::Buffer;
use ratatui::layout::Rect;
use ratatui::style::Style;
use unicode_width::{UnicodeWidthChar as _, UnicodeWidthStr as _};

/// Clears every cell in `area` and applies `style`.
pub fn fill(buf: &mut Buffer, area: Rect, style: Style) {
    for y in area.top()..area.bottom() {
        for x in area.left()..area.right() {
            buf[(x, y)].reset();
            buf[(x, y)].set_style(style);
        }
    }
}

/// Writes `text` at `(x, y)` within `max` cells; returns the cells used.
pub fn put(buf: &mut Buffer, x: u16, y: u16, text: &str, max: u16, style: Style) -> u16 {
    if max == 0 {
        return 0;
    }
    let (end, _) = buf.set_stringn(x, y, text, usize::from(max), style);
    end - x
}

/// Draws a thin rounded frame (`╭─╮│╰─╯`) just inside `area`.
pub fn border(buf: &mut Buffer, area: Rect, style: Style) {
    if area.width < 2 || area.height < 2 {
        return;
    }
    let (right, bottom) = (area.right() - 1, area.bottom() - 1);
    for x in area.left()..=right {
        buf[(x, area.y)].set_symbol("─").set_style(style);
        buf[(x, bottom)].set_symbol("─").set_style(style);
    }
    for y in area.top()..=bottom {
        buf[(area.x, y)].set_symbol("│").set_style(style);
        buf[(right, y)].set_symbol("│").set_style(style);
    }
    buf[(area.x, area.y)].set_symbol("╭");
    buf[(right, area.y)].set_symbol("╮");
    buf[(area.x, bottom)].set_symbol("╰");
    buf[(right, bottom)].set_symbol("╯");
}

/// Returns a `width × height` rectangle centred inside `area`, clamped to fit.
#[must_use]
pub fn center(area: Rect, width: u16, height: u16) -> Rect {
    let w = width.min(area.width);
    let h = height.min(area.height);
    Rect::new(
        area.x + (area.width - w) / 2,
        area.y + (area.height - h) / 2,
        w,
        h,
    )
}

/// Shrinks `area` by `horizontal` cells on left/right and `vertical` on top/bottom.
#[must_use]
pub fn inset(area: Rect, horizontal: u16, vertical: u16) -> Rect {
    Rect::new(
        area.x.saturating_add(horizontal).min(area.right()),
        area.y.saturating_add(vertical).min(area.bottom()),
        area.width.saturating_sub(horizontal.saturating_mul(2)),
        area.height.saturating_sub(vertical.saturating_mul(2)),
    )
}

/// Display width of `text` in terminal cells.
#[must_use]
pub fn width(text: &str) -> usize {
    text.width()
}

/// Display width of `text` clamped to `u16`.
#[must_use]
pub fn cells(text: &str) -> u16 {
    u16::try_from(width(text)).unwrap_or(u16::MAX)
}

/// Display width of a single character in terminal cells.
#[must_use]
pub fn char_width(c: char) -> usize {
    c.width().unwrap_or(0)
}

/// Keeps the end of `text` within `max` cells, marking the cut with `…`.
#[must_use]
pub fn truncate_left(text: &str, max: usize) -> String {
    if width(text) <= max {
        return text.to_owned();
    }
    if max == 0 {
        return String::new();
    }
    let mut out: String = text
        .chars()
        .rev()
        .scan(0, |w, c| {
            *w += char_width(c);
            (*w < max).then_some(c)
        })
        .collect();
    out.push('…');
    out.chars().rev().collect()
}

/// Keeps the start of `text` within `max` cells, marking the cut with `…`.
#[must_use]
pub fn truncate_right(text: &str, max: usize) -> String {
    if width(text) <= max {
        return text.to_owned();
    }
    if max == 0 {
        return String::new();
    }
    let mut out = String::new();
    let mut used = 0;
    for c in text.chars() {
        let cw = char_width(c);
        if used + cw >= max {
            break;
        }
        out.push(c);
        used += cw;
    }
    out.push('…');
    out
}

/// `text` less its first `n` display cells.
#[must_use]
pub fn skip_cells(text: &str, n: usize) -> String {
    let mut skipped = 0;
    text.chars()
        .skip_while(|c| {
            let w = char_width(*c);
            let skip = skipped + w <= n;
            if skip {
                skipped += w;
            }
            skip
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn centers_and_insets_rects() {
        let full = Rect::new(0, 0, 100, 40);
        assert_eq!(center(full, 60, 20), Rect::new(20, 10, 60, 20));
        assert_eq!(center(full, 120, 50), full);
        assert_eq!(
            inset(Rect::new(10, 5, 20, 10), 2, 1),
            Rect::new(12, 6, 16, 8)
        );
        assert_eq!(inset(Rect::new(0, 0, 2, 1), 5, 5), Rect::new(2, 1, 0, 0));
    }

    #[test]
    fn truncates_and_skips_by_display_width() {
        assert_eq!(truncate_left("abcdef", 4), "…def");
        assert_eq!(truncate_right("abcdef", 4), "abc…");
        assert_eq!(truncate_left("abc", 4), "abc");
        assert_eq!(skip_cells("abcdef", 2), "cdef");
        assert_eq!(skip_cells("日本語", 2), "本語");
    }
}
