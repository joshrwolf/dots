//! Colours derived from the terminal's own theme via [`dots_tui::theme`].

pub(crate) use dots_tui::theme::{Detected, Rgb, luma, mix, query, rgb};
use ratatui::style::Color;

use crate::highlight::Role;

/// Every colour the viewer paints.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Palette {
    pub(crate) dark: bool,
    pub(crate) bg: Color,
    pub(crate) fg: Color,
    pub(crate) muted: Color,
    pub(crate) faint: Color,
    pub(crate) rule: Color,
    pub(crate) panel: Color,
    pub(crate) selection: Color,
    pub(crate) accent: Color,
    pub(crate) green: Color,
    pub(crate) red: Color,
    pub(crate) yellow: Color,
    /// Modified files: yellow, deepened when too pale for the background.
    pub(crate) amber: Color,
    /// Quieter counts for lists.
    pub(crate) green_dim: Color,
    pub(crate) red_dim: Color,
    pub(crate) add_bg: Color,
    pub(crate) add_emph: Color,
    pub(crate) add_gutter: Color,
    pub(crate) del_bg: Color,
    pub(crate) del_emph: Color,
    pub(crate) del_gutter: Color,
    /// Moved code, in place of the added or removed tints.
    pub(crate) move_bg: Color,
    pub(crate) move_emph: Color,
    pub(crate) move_gutter: Color,
    pub(crate) move_fg: Color,
    pub(crate) gap_bg: Color,
    pub(crate) header_bg: Color,
    pub(crate) filler: Color,
    syntax: [Color; Role::COUNT],
    /// The raw values, for images drawn outside the cell grid.
    pub(crate) rgb: RawColors,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct RawColors {
    pub(crate) bg: Rgb,
    pub(crate) fg: Rgb,
    pub(crate) muted: Rgb,
    pub(crate) green: Rgb,
    pub(crate) red: Rgb,
    pub(crate) amber: Rgb,
    pub(crate) accent: Rgb,
    pub(crate) header_bg: Rgb,
}

impl Palette {
    pub(crate) fn new(detected: Detected) -> Self {
        let d = detected.complete();
        let (Some(bg), Some(fg)) = (d.bg, d.fg) else {
            unreachable!("complete() fills both")
        };
        let [red, green, yellow, blue, magenta, cyan] = d.ansi.map(|c| c.unwrap_or(fg));
        let dark = luma(bg) < 0.5;
        // Dark backgrounds need more colour for a tint to read. Whole lines
        // get a soft tint and their changed parts a strong one.
        let (row, emph, gutter) = if dark {
            (0.11, 0.38, 0.22)
        } else {
            (0.065, 0.28, 0.14)
        };
        let muted = mix(fg, bg, 0.45);
        // Pale terminal yellows vanish on light backgrounds; deepen only those.
        let amber = if !dark && luma(yellow) > 0.5 {
            mix(yellow, fg, 0.35)
        } else {
            yellow
        };
        let header_bg = mix(bg, fg, if dark { 0.08 } else { 0.045 });
        let syntax_of = |role: Role| -> Rgb {
            match role {
                Role::Keyword => magenta,
                Role::String => green,
                Role::Comment => muted,
                Role::Function => blue,
                Role::Type | Role::Attribute => yellow,
                Role::Constant | Role::Macro => cyan,
                Role::Operator | Role::Punctuation => mix(fg, bg, 0.25),
                Role::Plain | Role::Property | Role::Variable => fg,
                Role::Tag => red,
            }
        };
        let mut syntax = [Color::Reset; Role::COUNT];
        for role in Role::ALL {
            syntax[role as usize] = rgb(syntax_of(role));
        }
        Self {
            dark,
            bg: rgb(bg),
            fg: rgb(fg),
            muted: rgb(muted),
            faint: rgb(mix(fg, bg, 0.65)),
            rule: rgb(mix(fg, bg, 0.85)),
            panel: rgb(mix(bg, fg, if dark { 0.04 } else { 0.025 })),
            selection: rgb(mix(bg, blue, if dark { 0.25 } else { 0.14 })),
            accent: rgb(blue),
            green: rgb(green),
            red: rgb(red),
            yellow: rgb(yellow),
            amber: rgb(amber),
            green_dim: rgb(mix(green, bg, 0.3)),
            red_dim: rgb(mix(red, bg, 0.3)),
            add_bg: rgb(mix(bg, green, row)),
            add_emph: rgb(mix(bg, green, emph)),
            add_gutter: rgb(mix(bg, green, gutter)),
            del_bg: rgb(mix(bg, red, row)),
            del_emph: rgb(mix(bg, red, emph)),
            del_gutter: rgb(mix(bg, red, gutter)),
            move_bg: rgb(mix(bg, magenta, row)),
            move_emph: rgb(mix(bg, magenta, emph)),
            move_gutter: rgb(mix(bg, magenta, gutter)),
            move_fg: rgb(magenta),
            gap_bg: rgb(mix(bg, blue, if dark { 0.10 } else { 0.06 })),
            header_bg: rgb(header_bg),
            filler: rgb(mix(bg, fg, if dark { 0.03 } else { 0.02 })),
            syntax,
            rgb: RawColors {
                bg,
                fg,
                muted,
                green,
                red,
                amber,
                accent: blue,
                header_bg,
            },
        }
    }

    pub(crate) fn syntax(&self, role: Role) -> Color {
        self.syntax[role as usize]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tints_stay_close_to_the_background_in_both_themes() {
        for (detected, dark) in [(Detected::light(), false), (Detected::dark(), true)] {
            let p = Palette::new(detected);
            assert_eq!(p.dark, dark);
            let Color::Rgb(r, g, b) = p.add_bg else {
                panic!("rgb")
            };
            let bg = detected.bg.expect("set");
            let distance = |c: Rgb| (luma(c) - luma(bg)).abs();
            assert!(distance((r, g, b)) < 0.2, "add tint is subtle");
            let Color::Rgb(r2, g2, b2) = p.add_emph else {
                panic!("rgb")
            };
            assert!(
                distance((r2, g2, b2)) > distance((r, g, b)),
                "emphasis is stronger"
            );
        }
    }

    #[test]
    fn missing_colours_fall_back_by_background() {
        let p = Palette::new(Detected {
            bg: Some((0, 0, 0)),
            ..Detected::default()
        });
        assert!(p.dark);
        assert_eq!(
            p,
            Palette::new(Detected {
                bg: Some((0, 0, 0)),
                ..Detected::dark()
            })
        );
    }
}
