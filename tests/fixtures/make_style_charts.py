"""Renders charts in the styles people really use: dashed, dotted, translucent, dark, themed.

All data is synthetic. Needs matplotlib, seaborn, plotnine and pillow, in a virtual environment:
python tests/fixtures/make_style_charts.py
"""
import os
import warnings

os.environ["SOURCE_DATE_EPOCH"] = "0"  # keeps dates out of the files

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
import seaborn as sns
from PIL import Image
from plotnine import aes, facet_wrap, geom_line, geom_point, ggplot, scale_colour_manual

warnings.filterwarnings("ignore")
here = os.path.dirname(os.path.abspath(__file__))
TAB = ["#1f77b4", "#ff7f0e", "#2ca02c", "#d62728"]
x = np.linspace(0, 10, 60)
matplotlib.rcParams["svg.hashsalt"] = "cvdproof"


def save(fig, name, kinds="png svg", dpi=100):
    for kind in kinds.split():
        metadata = {"Date": None} if kind == "svg" else None
        fig.savefig(os.path.join(here, f"{name}.{kind}"), metadata=metadata, dpi=dpi)
    plt.close(fig)


def lines(styles, colours=TAB, **kw):
    fig, ax = plt.subplots(figsize=(6.4, 4.2))
    for i, (c, s) in enumerate(zip(colours, styles)):
        ax.plot(x, np.sin(x / 2 + i) + i * 0.7, s, color=c, **kw)
    return fig


save(lines(["-", "--", ":", "-."]), "style-mixed")
save(lines(["--"] * 4), "style-dashed", "png")
save(lines([":"] * 4), "style-dotted", "png")
save(lines(["x"] * 4, markersize=6), "style-crosses", "png")
save(lines(["-", "--", ":"], TAB[1:]), "style-three", "png")
save(lines(["-", "--", ":"], TAB[1:] + TAB[:1], lw=1.5), "style-coarse", "png", dpi=72)

fig = lines(["-"] * 4)
path = os.path.join(here, "style-shrunk.png")
fig.savefig(path, dpi=200)
plt.close(fig)
image = Image.open(path).convert("RGB")
image.resize((640, round(640 * image.height / image.width)), Image.LANCZOS).save(path)

fig, ax = plt.subplots(figsize=(6.4, 4.2))
ax.bar(range(5), [3, 5, 2, 4, 6], color="#1f77b4")
ax.plot(range(5), [7, 7.5, 7.2, 8, 7.6], color="#8fbbda", lw=1.2)
save(fig, "style-tint-line")

fig, ax = plt.subplots(figsize=(6.4, 4.2))
ax.bar([0, 2, 4], [3, 2, 6], color="#ff0000")
ax.bar([1, 3], [5, 4], color="#0000ff")
ax.plot(range(5), [7, 7.5, 7.2, 8, 7.6], color="#800080", lw=1.2)
save(fig, "style-purple-line")

for style, name in [("ggplot", "theme-ggplot"), ("seaborn-v0_8-whitegrid", "theme-seaborn"), ("dark_background", "theme-dark")]:
    with plt.style.context(style):
        save(lines(["-"] * 3, ["#e69f00", "#0072b2", "#009e73"]), name)

with plt.style.context("default"):
    fig, ax = plt.subplots(figsize=(6.4, 4.2))
    for i, c in enumerate(TAB[:2]):
        ax.scatter(np.sin(x) + i * 3, np.cos(x * 1.7), color=c, alpha=0.5, s=40, linewidths=0)
    save(fig, "style-translucent")

frame = pd.DataFrame({"x": np.tile(x, 3), "y": np.concatenate([np.sin(x / 2 + i) + i for i in range(3)]),
                      "g": np.repeat(["a", "b", "c"], 60), "f": np.tile(np.repeat(["p", "q"], 30), 3)})
with sns.axes_style("darkgrid"):
    fig, ax = plt.subplots(figsize=(6.4, 4.2))
    sns.lineplot(frame, x="x", y="y", hue="g", style="g", ax=ax, palette=TAB[:3])
    save(fig, "seaborn-darkgrid")

base = (ggplot(frame, aes("x", "y", colour="g")) + geom_line()
        + scale_colour_manual(values=["#F8766D", "#00BA38", "#619CFF"]))
for plot, name in [(base + geom_point(size=1), "plotnine"), (base + facet_wrap("f"), "plotnine-facets")]:
    for kind in ("png", "svg"):
        plot.save(os.path.join(here, f"{name}.{kind}"), width=6.4, height=4.2, dpi=100, verbose=False)
