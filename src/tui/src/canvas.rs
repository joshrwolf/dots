//! Bundled typography (`Inter` and `JetBrains Mono`) and 2D pixel helpers
//! over `tiny-skia` and `cosmic-text` for drawing crisp Kitty-graphics
//! widgets and offline frame shots identically on every host.

use std::sync::Arc;

pub use cosmic_text::{
    self, Attrs, Buffer, Family, FontSystem, Metrics, Shaping, SwashCache, Weight, fontdb,
};
pub use tiny_skia::{self, Paint, Pixmap};

use crate::theme::Rgb;

/// The fonts built into the library. Pictures draw only with these, so
/// they look the same on every host, including hosts without system fonts.
const FONTS: [&[u8]; 4] = [
    include_bytes!("../fonts/Inter-Regular.ttf"),
    include_bytes!("../fonts/Inter-SemiBold.ttf"),
    include_bytes!("../fonts/JetBrainsMono-Regular.ttf"),
    include_bytes!("../fonts/JetBrainsMono-Bold.ttf"),
];
const SANS_SERIF: &str = "Inter";
const MONOSPACE: &str = "JetBrains Mono";

/// A font system holding only the bundled sans-serif and monospace faces.
pub fn font_system() -> FontSystem {
    let mut db = fontdb::Database::new();
    for data in FONTS {
        db.load_font_source(fontdb::Source::Binary(Arc::new(data)));
    }
    db.set_sans_serif_family(SANS_SERIF);
    db.set_monospace_family(MONOSPACE);
    // The locale only orders system fallback fonts, which this system has none of.
    FontSystem::new_with_locale_and_db("en-US".to_owned(), db)
}

/// Reusable font system and glyph cache for drawing pixel widgets.
pub struct Fonts {
    pub system: FontSystem,
    pub cache: SwashCache,
}

impl std::fmt::Debug for Fonts {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Fonts").finish_non_exhaustive()
    }
}

impl Default for Fonts {
    fn default() -> Self {
        Self::new()
    }
}

impl Fonts {
    pub fn new() -> Self {
        Self {
            system: font_system(),
            cache: SwashCache::new(),
        }
    }

    fn shape(&mut self, spans: &[(&str, Rgb, Weight)], size: f32) -> Buffer {
        let mut buffer = Buffer::new(&mut self.system, Metrics::new(size, size * 1.25));
        buffer.set_size(None, None);
        let spans = spans.iter().map(|(t, c, w)| {
            (
                *t,
                Attrs::new()
                    .family(Family::SansSerif)
                    .weight(*w)
                    .color(text_color(*c)),
            )
        });
        buffer.set_rich_text(
            spans,
            &Attrs::new().family(Family::SansSerif),
            Shaping::Advanced,
            None,
        );
        buffer.shape_until_scroll(&mut self.system, false);
        buffer
    }

    /// Width of `text` in pixels when drawn in sans-serif at `size` and `weight`.
    pub fn measure(&mut self, text: &str, size: f32, weight: Weight) -> f32 {
        if text.is_empty() {
            return 0.0;
        }
        let b = self.shape(&[(text, (0, 0, 0), weight)], size);
        b.layout_runs().map(|r| r.line_w).fold(0.0, f32::max)
    }

    /// Draws sans-serif spans with their vertical centre at `mid`, blending
    /// glyph coverage over the opaque background.
    #[expect(clippy::many_single_char_names, reason = "glyph coordinates")]
    pub fn draw_text(
        &mut self,
        pixmap: &mut Pixmap,
        spans: &[(&str, Rgb, Weight)],
        x: f32,
        mid: f32,
        size: f32,
    ) {
        let mut b = self.shape(spans, size);
        let line_h = size * 1.25;
        let top = mid - line_h / 2.0;
        let (w, h) = (pixmap.width(), pixmap.height());
        let data = pixmap.data_mut();
        b.draw(
            &mut self.system,
            &mut self.cache,
            text_color((0, 0, 0)),
            |gx, gy, gw, gh, color| {
                let a = u32::from(color.a());
                if a == 0 {
                    return;
                }
                #[expect(
                    clippy::cast_possible_truncation,
                    reason = "glyph positions are within the pixmap"
                )]
                let (ox, oy) = (x as i32 + gx, top as i32 + gy);
                for yy in oy..oy + i32::try_from(gh).unwrap_or(0) {
                    for xx in ox..ox + i32::try_from(gw).unwrap_or(0) {
                        let (Ok(ux), Ok(uy)) = (u32::try_from(xx), u32::try_from(yy)) else {
                            continue;
                        };
                        if ux >= w || uy >= h {
                            continue;
                        }
                        let i = ((uy * w + ux) * 4) as usize;
                        let blend = |d: u8, s: u8| {
                            u8::try_from((u32::from(s) * a + u32::from(d) * (255 - a)) / 255)
                                .unwrap_or(255)
                        };
                        data[i] = blend(data[i], color.r());
                        data[i + 1] = blend(data[i + 1], color.g());
                        data[i + 2] = blend(data[i + 2], color.b());
                        data[i + 3] = 255;
                    }
                }
            },
        );
    }
}

pub fn skia(c: Rgb) -> tiny_skia::Color {
    tiny_skia::Color::from_rgba8(c.0, c.1, c.2, 255)
}

pub fn text_color(c: Rgb) -> cosmic_text::Color {
    cosmic_text::Color::rgb(c.0, c.1, c.2)
}

pub fn paint(c: Rgb) -> Paint<'static> {
    let mut p = Paint::default();
    p.set_color(skia(c));
    p.anti_alias = true;
    p
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_fonts_cover_sans_and_mono_weights() {
        let fonts = font_system();
        for (family, weight) in [
            (Family::SansSerif, Weight::NORMAL),
            (Family::SansSerif, Weight::SEMIBOLD),
            (Family::Monospace, Weight::NORMAL),
            (Family::Monospace, Weight::BOLD),
        ] {
            let query = fontdb::Query {
                families: &[family],
                weight,
                ..fontdb::Query::default()
            };
            let got = fonts
                .db()
                .query(&query)
                .and_then(|id| fonts.db().face(id))
                .map(|face| face.weight);
            assert_eq!(got, Some(weight), "{family:?} at {weight:?}");
        }
        let width = Fonts::new().measure("src/a.rs", 12.0, Weight::SEMIBOLD);
        assert!(width > 0.0, "text measures {width}");
    }
}
