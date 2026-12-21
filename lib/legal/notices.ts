/**
 * Open source code the site sends to browsers under a license that asks for a notice, shown on
 * /licenses (app/licenses/page.tsx, linked from the footer). tests/legal-pages.test.ts checks each
 * entry against the version installed.
 */
export interface OpenSourceNotice {
  /** Its heading on the page (a capital first, no comma). */
  title: string;
  /** The npm package. */
  name: string;
  version: string;
  /** Its SPDX license name. */
  license: string;
  /** What it does on the site, in a sentence. */
  use: string;
  source: string;
  /** The libraries inside it, under the same license. */
  contains: Array<{ name: string; source: string }>;
}

export const NOTICES: OpenSourceNotice[] = [
  {
    title: "The iPhone photo reader",
    name: "libheif-js",
    version: "1.23.5",
    license: "LGPL-3.0",
    use: "When your browser can't open an iPhone photo (a HEIC file) itself, this reads the photo on your own device, so it can be cropped and sent like any other. It is a file of its own, loaded only then.",
    source: "https://github.com/catdad-experiments/libheif-js",
    contains: [
      { name: "libheif", source: "https://github.com/strukturag/libheif" },
      { name: "libde265", source: "https://github.com/strukturag/libde265" },
    ],
  },
];

/** The full license texts the notices refer to. */
export const LICENSE_TEXTS: Record<string, { label: string; url: string }> = {
  "LGPL-3.0": { label: "GNU Lesser General Public License, version 3", url: "https://www.gnu.org/licenses/lgpl-3.0.html" },
};
