"""Single-page Turf Studio UI invariants: compact controls, no legacy clutter."""
from app import config

JS = config.STATIC_DIR / "js"
read = lambda f: (JS / f).read_text(encoding="utf-8")  # noqa: E731


def test_workspace_has_consolidated_controls():
    ws = "\n".join(l for l in read("workspace.js").splitlines() if not l.lstrip().startswith("//"))
    css = (config.STATIC_DIR / "styles.css").read_text(encoding="utf-8")
    for must in ("reelKinds", "export_clip", "Find Celebrations", "Set Contact at Playhead",
                 "Scorecard Map", "+ Add 3.5s Clip at Playhead", "sticky",
                 "Standings", "Over 1", "Pin &amp; Re-sync Over", "Flag Over at Playhead",
                 "Sequential", "data-seq-clip",
                 "Highlight Reel", "Export Clip", "data-cap-file", "muteBtn", "Meta"):
        assert must in ws or must in css, must


def test_workspace_omits_removed_clutter():
    ws = "\n".join(l for l in read("workspace.js").splitlines() if not l.lstrip().startswith("//"))
    for gone in ("YouTube", "All-round", "Snap to Hit", "GoPro", "Photo or PDF", "Set the look",
                 "Instagram / FB", "Instagram/FB", "Facebook / Meta"):
        assert gone not in ws, gone
