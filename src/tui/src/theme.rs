//! Terminal colour queries (OSC 10, 11 and 4), linear RGB mixing, and
//! light/dark defaults for building terminal-derived palettes.

use std::fmt::Write as _;

use ratatui::style::Color;

pub type Rgb = (u8, u8, u8);

/// What the terminal reported.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Detected {
    pub fg: Option<Rgb>,
    pub bg: Option<Rgb>,
    /// Palette colours 1 to 6: red, green, yellow, blue, magenta, cyan.
    pub ansi: [Option<Rgb>; 6],
}

impl Detected {
    pub fn light() -> Self {
        Self {
            fg: Some((0x24, 0x29, 0x2f)),
            bg: Some((0xff, 0xff, 0xff)),
            ansi: [
                Some((0xcf, 0x22, 0x2e)),
                Some((0x1a, 0x7f, 0x37)),
                Some((0x9a, 0x67, 0x00)),
                Some((0x09, 0x69, 0xda)),
                Some((0x82, 0x50, 0xdf)),
                Some((0x1b, 0x7c, 0x83)),
            ],
        }
    }

    pub fn dark() -> Self {
        Self {
            fg: Some((0xe6, 0xed, 0xf3)),
            bg: Some((0x0d, 0x11, 0x17)),
            ansi: [
                Some((0xff, 0x7b, 0x72)),
                Some((0x3f, 0xb9, 0x50)),
                Some((0xd2, 0x99, 0x22)),
                Some((0x58, 0xa6, 0xff)),
                Some((0xbc, 0x8c, 0xff)),
                Some((0x39, 0xc5, 0xcf)),
            ],
        }
    }

    /// Fills whatever the terminal did not report from the built-in theme
    /// matching its background.
    #[must_use]
    pub fn complete(self) -> Self {
        let dark = self.bg.is_some_and(|bg| luma(bg) < 0.5);
        let fallback = if dark { Self::dark() } else { Self::light() };
        let mut ansi = self.ansi;
        for (slot, alt) in ansi.iter_mut().zip(fallback.ansi) {
            *slot = slot.or(alt);
        }
        Self {
            fg: self.fg.or(fallback.fg),
            bg: self.bg.or(fallback.bg),
            ansi,
        }
    }
}

/// Mixes `a` toward `b` by `t` in `0.0..=1.0`.
pub fn mix(a: Rgb, b: Rgb, t: f32) -> Rgb {
    let m = |x: u8, y: u8| {
        let v = f32::from(x) + (f32::from(y) - f32::from(x)) * t;
        #[expect(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "clamped to 0..=255 first"
        )]
        let v = v.round().clamp(0.0, 255.0) as u8;
        v
    };
    (m(a.0, b.0), m(a.1, b.1), m(a.2, b.2))
}

/// Relative luminance in `0.0..=1.0`.
pub fn luma(c: Rgb) -> f32 {
    (0.2126 * f32::from(c.0) + 0.7152 * f32::from(c.1) + 0.0722 * f32::from(c.2)) / 255.0
}

pub fn rgb(c: Rgb) -> Color {
    Color::Rgb(c.0, c.1, c.2)
}

/// The colour query; [`crate::terminal::END_OF_REPLIES`] must follow it.
pub fn query() -> String {
    let mut q = String::from("\x1b]10;?\x1b\\\x1b]11;?\x1b\\");
    for i in 1..=6 {
        let _ = write!(q, "\x1b]4;{i};?\x1b\\");
    }
    q
}

/// Reads OSC colour replies terminated by BEL or ST.
pub fn parse(reply: &[u8]) -> Detected {
    let text = String::from_utf8_lossy(reply);
    let mut d = Detected::default();
    for part in text.split("\x1b]").skip(1) {
        let body = &part[..part.find(['\x07', '\x1b']).unwrap_or(part.len())];
        let Some((head, spec)) = body.split_once(";rgb:") else {
            continue;
        };
        let Some(color) = parse_rgb(spec) else {
            continue;
        };
        match head {
            "10" => d.fg = Some(color),
            "11" => d.bg = Some(color),
            other => {
                if let Some(i) = other
                    .strip_prefix("4;")
                    .and_then(|i| i.parse::<usize>().ok())
                    && (1..=6).contains(&i)
                {
                    d.ansi[i - 1] = Some(color);
                }
            }
        }
    }
    d
}

/// An X11 colour spec such as `ffff/8080/0000`, one to four hex digits each.
fn parse_rgb(spec: &str) -> Option<Rgb> {
    let mut parts = spec.split('/').map(|h| {
        if h.is_empty() || h.len() > 4 {
            return None;
        }
        let v = u32::from_str_radix(h, 16).ok()?;
        let max = (1u32 << (4 * h.len())) - 1;
        u8::try_from((v * 255 + max / 2) / max).ok()
    });
    let c = (parts.next()??, parts.next()??, parts.next()??);
    parts.next().is_none().then_some(c)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mixes_colours_linearly() {
        assert_eq!(mix((0, 0, 0), (255, 255, 255), 0.5), (128, 128, 128));
        assert_eq!(mix((10, 20, 30), (10, 20, 30), 0.7), (10, 20, 30));
        assert_eq!(mix((255, 0, 0), (0, 0, 255), 0.0), (255, 0, 0));
    }

    #[test]
    fn parses_osc_replies_in_both_terminators() {
        let reply = b"\x1b]11;rgb:ffff/ffff/ffff\x1b\\\x1b]10;rgb:24/29/2f\x07\x1b]4;2;rgb:1a1a/7f7f/3737\x1b\\\x1b[?62;22c";
        let d = parse(reply);
        assert_eq!(d.bg, Some((255, 255, 255)));
        assert_eq!(d.fg, Some((0x24, 0x29, 0x2f)));
        assert_eq!(d.ansi[1], Some((0x1a, 0x7f, 0x37)));
    }
}
