# FrameLab Agent Instructions

When working with structural modeling, analysis, model checking, or design tasks in this repository (including converting structural floor plan images, CAD/DXF files, PDFs, or text descriptions into FrameLab models and computing results):

- Read and follow [.agents/skills/framelab-headless/SKILL.md](.agents/skills/framelab-headless/SKILL.md) first.
- Use [headless.js](headless.js) in Node.js for zero-DOM modeling, 53-rule checking, wind/response-spectrum/static analysis, RC/steel design, 10-chapter overall indicator evaluation, SVG rebar plan export, and `.framelab.json` snapshot generation compatible with `index.html`.
