// Captured from cli/cli 88e8d7abc3e5b1429f05d6902e7da61b91f23f1b
// with ghmock, 2026-12-01, at 120 columns. Preserve padding and final LFs.
export const heading = "\nShowing 2 of 2 open issues in example.invalid/garden\n\n";
const headings = "\x1b[0;2;4;37mID \x1b[0m  \x1b[0;2;4;37mTITLE                 \x1b[0m  \x1b[0;2;4;37mLABELS       \x1b[0m  \x1b[0;2;4;37mUPDATED         \x1b[0m\n";
export const defaultTable = headings +
  "\x1b[0;32m#12\x1b[0m  Update seed list        enhancement    \x1b[38;5;242mabout 1 day ago\x1b[0m\n" +
  "\x1b[0;32m#7 \x1b[0m  Document crop rotation  documentation  \x1b[38;5;242mabout 8 days ago\x1b[0m\n";
export const labelTable = headings +
  "\x1b[0;32m#12\x1b[0m  Update seed list        \x1b[38;2;162;238;239menhancement\x1b[0m    \x1b[38;5;242mabout 1 day ago\x1b[0m\n" +
  "\x1b[0;32m#7 \x1b[0m  Document crop rotation  \x1b[38;2;0;117;202mdocumentation\x1b[0m  \x1b[38;5;242mabout 8 days ago\x1b[0m\n";
export const pipedTable = "12\tOPEN\tUpdate seed list\tenhancement\t2026-11-30T06:00:00Z\n" +
  "7\tOPEN\tDocument crop rotation\tdocumentation\t2026-11-23T06:00:00Z\n";
export const emptyMessage = "no issues match your search in example.invalid/garden\n";
