# Security

Please report a vulnerability through GitHub's private vulnerability reporting: open the **Security**
tab of this repository and choose **Report a vulnerability**. Do not open a public issue for it.

The parts most worth attention are the SVG sanitiser (`src/core/svg.ts`) and the Content Security
Policy (`vite.config.ts`). A useful report has a small file that shows the problem.

Only the latest version is supported.
