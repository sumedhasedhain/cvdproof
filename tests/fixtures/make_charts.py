"""Renders the matplotlib test charts. All data is synthetic.

Run with a Python that has matplotlib: python tests/fixtures/make_charts.py
"""
import os
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np

here = os.path.dirname(os.path.abspath(__file__))
TAB = ["#1f77b4", "#ff7f0e", "#2ca02c", "#d62728", "#9467bd", "#8c564b"]
plt.rcParams["svg.hashsalt"] = "cvdproof"
rng = np.random.default_rng(12)
x = np.linspace(0, 10, 60)


def save(fig, name, *kinds):
    for kind in kinds:
        metadata = {"Date": None} if kind == "svg" else None
        fig.savefig(os.path.join(here, f"{name}.{kind}"), metadata=metadata)
    plt.close(fig)


fig, ax = plt.subplots(figsize=(7, 4.2), dpi=100)
for i, c in enumerate(TAB[:4]):
    ax.plot(x, np.sin(x / 2 + i) + i * 0.7, color=c, label=f"Series {i + 1}")
ax.set_title("Synthetic lines"); ax.legend(); ax.grid(alpha=0.3)
save(fig, "mpl-lines", "png", "svg")

fig, ax = plt.subplots(figsize=(7, 4.2), dpi=100)
ax.bar([f"G{i}" for i in range(6)], rng.integers(20, 90, 6), color=TAB)
ax.set_title("Synthetic bars")
save(fig, "mpl-bars", "png", "svg", "jpg")

fig, ax = plt.subplots(figsize=(7, 4.2), dpi=100)
ax.set_facecolor("#ebebeb")
for c in TAB[:3]:
    ax.scatter(rng.random(40), rng.random(40), color=c, s=30)
ax.grid(color="white")
save(fig, "mpl-scatter", "png", "svg")

fig, ax = plt.subplots(figsize=(7, 4.2), dpi=100)
for i, c in enumerate(TAB[:3]):
    y = np.sin(x / 2 + i) + i
    ax.plot(x, y, color=c)
    ax.fill_between(x, y - 0.3, y + 0.3, color=c, alpha=0.25, linewidth=0)
save(fig, "mpl-bands", "svg")

fig, ax = plt.subplots(figsize=(7, 4.2), dpi=100)
for i, c in enumerate(["#56b4e9", "#0072b2", "#d55e00"]):
    ax.plot(x, np.cos(x / 2 + i) + i, color=c, lw=1.0)
fig.patch.set_facecolor("#10141a"); ax.set_facecolor("#10141a")
save(fig, "mpl-dark-thin", "png")

fig, ax = plt.subplots(figsize=(7, 4.2), dpi=100)
ax.imshow(np.add.outer(np.arange(60), np.arange(90)), cmap="viridis", aspect="auto")
save(fig, "mpl-heatmap", "png")
