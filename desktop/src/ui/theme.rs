//! Warm desktop neutrals with qop's terracotta accent. Inter for text, Paper Mono for metadata.

use rune::{Color, Spring, SpringPair, TextStyle, color::hex, oklch};

/// Inter and Paper Mono (both OFL), decompressed from `web/public/fonts/InterVariable.woff2` and
/// `web/fonts/PaperMono.woff2`. Both variable (Inter wght 100–900, Paper Mono 100–800).
pub const FONTS: &[&[u8]] = &[
    include_bytes!("../../assets/Inter.ttf"),
    include_bytes!("../../assets/PaperMono.ttf"),
];
/// The sans slot is Inter; `TextStyle::mono` picks Paper Mono.
pub const FAMILIES: (&str, &str) = ("Inter Variable", "Paper Mono");

/// The palette for one appearance. Built per view from the system appearance.
#[derive(Clone, Copy, Debug)]
pub struct Theme {
    /// Room the window's own controls take at the leading edge of the titlebar band (the macOS
    /// traffic lights); 0 where the native frame stays. Set per frame from `Cx::chrome_insets`.
    pub controls_lead: f32,
    pub sidebar: Color,
    pub sidebar_veil: Color,
    /// The main canvas.
    pub paper: Color,
    pub ink: Color,
    /// Secondary text and metadata.
    pub muted: Color,
    /// Decorative marks; use muted for readable secondary text.
    pub faint: Color,
    pub element: Color,
    pub chip: Color,
    pub hover: Color,
    pub border: Color,
    /// Brand terracotta for fills and art (`--qp-orange`).
    pub brand: Color,
    pub on_brand: Color,
    /// Terracotta that reads as text on paper, AA (`--qp-link`).
    pub link: Color,
    pub primary_hover: Color,
    pub danger: Color,
    pub danger_chip: Color,
    pub danger_hover: Color,
    pub tint: Color,
    pub tint_border: Color,
    /// The app icon's tile behind the terracotta o (`--qp-mark-tile`).
    pub mark_tile: Color,
    pub mark_border: Color,
    /// The QR's light modules, a fixed pale tile in both themes so phones scan it.
    pub qr_light: Color,
    pub qr_dark: Color,
}

impl Theme {
    /// Leading padding for a row in the titlebar band: clear of the window's controls with a small
    /// gap, or `rest` where there are none.
    pub fn band_lead(&self, rest: f32) -> f32 {
        if self.controls_lead > 0.0 {
            self.controls_lead + space::M
        } else {
            rest
        }
    }

    pub fn new(dark: bool) -> Theme {
        let qr_light = oklch(0.985, 0.004, 80.0);
        let qr_dark = oklch(0.2, 0.008, 30.0);
        let neutral = |light, dark_hex| hex(if dark { dark_hex } else { light }).unwrap();
        let (brand, link, mark_tile) = if dark {
            (
                oklch(0.7, 0.12, 48.0),
                oklch(0.76, 0.12, 52.0),
                hex("#262422").unwrap(),
            )
        } else {
            (
                oklch(0.61, 0.112, 47.0),
                oklch(0.5, 0.11, 45.0),
                oklch(0.944, 0.02, 62.9),
            )
        };
        let paper = neutral("#faf9f7", "#191918");
        let sidebar = neutral("#f2f1ed", "#141413");
        let ink = neutral("#262522", "#ecebe8");
        let danger = neutral("#c2181d", "#fa6863");
        let border = neutral("#e4e2dd", "#2c2c29");
        Theme {
            controls_lead: 0.0,
            sidebar,
            sidebar_veil: sidebar.alpha(if dark { 0.78 } else { 0.72 }),
            paper,
            ink,
            muted: neutral("#615e57", "#9a9994"),
            faint: neutral("#807d75", "#6a6965"),
            element: neutral("#ffffff", "#20201e"),
            chip: neutral("#ebe9e4", "#282826"),
            hover: ink.alpha(if dark { 0.022 } else { 0.045 }),
            border,
            brand,
            on_brand: hex("#141413").unwrap(),
            link,
            primary_hover: paper.alpha(0.04),
            danger,
            danger_chip: danger.alpha(0.025),
            danger_hover: danger.alpha(0.012),
            tint: brand.alpha(if dark { 0.11 } else { 0.07 }),
            tint_border: brand.alpha(if dark { 0.23 } else { 0.28 }),
            mark_tile,
            mark_border: if dark { border } else { border.alpha(0.0) },
            qr_light,
            qr_dark,
        }
    }
}

pub mod radius {
    pub const PANEL: f32 = 12.0;
    pub const CARD: f32 = 10.0;
    pub const CONTROL: f32 = 8.0;
    pub const DETAIL: f32 = 6.0;
}

/// Type scale: Inter for reading, Paper Mono (`.mono()`) for small labels and digits.
pub mod type_ {
    use super::TextStyle;
    /// Screen headlines ("Nothing in the middle.").
    pub const DISPLAY: TextStyle = TextStyle::new(30.0, 600.0).lh(36.0).tracking(-0.9);
    /// Pane titles.
    pub const TITLE: TextStyle = TextStyle::new(20.0, 600.0).lh(26.0).tracking(-0.4);
    /// Lead paragraphs under a headline.
    pub const LEAD: TextStyle = TextStyle::new(16.0, 400.0).lh(24.0);
    pub const HEADING: TextStyle = TextStyle::new(14.0, 600.0).lh(20.0).tracking(-0.1);
    pub const BODY: TextStyle = TextStyle::new(14.0, 400.0).lh(20.0);
    pub const LABEL: TextStyle = TextStyle::new(13.0, 500.0).lh(18.0);
    pub const SMALL: TextStyle = TextStyle::new(13.0, 400.0).lh(18.0);
    /// Section labels, timestamps and status words, in Paper Mono, sentence case.
    pub const CAPTION: TextStyle = TextStyle::new(12.0, 400.0).lh(16.0).mono();
    /// Codes, fingerprints and countdowns that don't shift as they change.
    pub const DIGITS: TextStyle = TextStyle::new(12.0, 500.0)
        .lh(16.0)
        .mono()
        .features("'tnum' 1");
}

/// Spacing on a 4 pt grid.
pub mod space {
    pub const XS: f32 = 4.0;
    pub const S: f32 = 8.0;
    pub const M: f32 = 12.0;
    pub const L: f32 = 16.0;
    pub const XL: f32 = 24.0;
}

/// Motion: calm and quick, like the site's 0.15 s colour fades. Reduced motion is handled by
/// Rune (travel snaps, fades stay).
pub mod motion {
    use super::{Spring, SpringPair};
    /// A screen replacing another.
    pub const SCREEN: SpringPair = SpringPair::new(Spring::new(0.4, 0.0), Spring::new(0.2, 0.0));
    /// A message or row arriving.
    pub const ARRIVE: SpringPair = SpringPair::new(Spring::new(0.35, 0.08), Spring::new(0.18, 0.0));
    /// Small state changes: a status word, a copied label.
    pub const SWAP: SpringPair = SpringPair::new(Spring::new(0.22, 0.0), Spring::new(0.15, 0.0));
    /// The countdown bar emptying.
    pub const TICK: Spring = Spring::new(0.5, 0.0);
}

/// Height of the titlebar band the window draws: the sidebar, chat and onboarding headers, with
/// the macOS traffic lights centred in it.
pub const TITLEBAR: f32 = 48.0;
