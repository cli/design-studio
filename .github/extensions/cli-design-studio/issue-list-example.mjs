// Authentic Primer-styled gh issue output samples at 120 columns.
export const heading = "\nShowing 3 of 3 open issues in \x1b[1mexample.invalid/cli\x1b[0m\n\n";
const headings = "\x1b[0;2;4;37mID  \x1b[0m  \x1b[0;2;4;37mTITLE                               \x1b[0m  \x1b[0;2;4;37mLABELS       \x1b[0m  \x1b[0;2;4;37mUPDATED         \x1b[0m\n";
export const defaultTable = headings +
  "\x1b[0;32m#142\x1b[0m  Fix panic when piping output to jq    bug            \x1b[38;5;242mabout 2 hours ago\x1b[0m\n" +
  "\x1b[0;32m#139\x1b[0m  Support --json flag on release view   enhancement    \x1b[38;5;242mabout 1 day ago\x1b[0m\n" +
  "\x1b[0;32m#131\x1b[0m  Document color_labels config setting  documentation  \x1b[38;5;242mabout 4 days ago\x1b[0m\n";
export const labelTable = headings +
  "\x1b[0;32m#142\x1b[0m  Fix panic when piping output to jq    \x1b[38;2;215;58;74mbug\x1b[0m            \x1b[38;5;242mabout 2 hours ago\x1b[0m\n" +
  "\x1b[0;32m#139\x1b[0m  Support --json flag on release view   \x1b[38;2;162;238;239menhancement\x1b[0m    \x1b[38;5;242mabout 1 day ago\x1b[0m\n" +
  "\x1b[0;32m#131\x1b[0m  Document color_labels config setting  \x1b[38;2;0;117;202mdocumentation\x1b[0m  \x1b[38;5;242mabout 4 days ago\x1b[0m\n";
export const pipedTable = "142\tOPEN\tFix panic when piping output to jq\tbug\t2026-12-01T10:00:00Z\n" +
  "139\tOPEN\tSupport --json flag on release view\tenhancement\t2026-11-30T12:00:00Z\n" +
  "131\tOPEN\tDocument color_labels config setting\tdocumentation\t2026-11-27T12:00:00Z\n";
export const emptyMessage = "no issues match your search in example.invalid/cli\n";

// Legacy captured garden fixture bytes preserved for fixture-check tests.
export const legacyHeading = "\nShowing 2 of 2 open issues in example.invalid/garden\n\n";
const legacyHeadings = "\x1b[0;2;4;37mID \x1b[0m  \x1b[0;2;4;37mTITLE                 \x1b[0m  \x1b[0;2;4;37mLABELS       \x1b[0m  \x1b[0;2;4;37mUPDATED         \x1b[0m\n";
export const legacyDefaultTable = legacyHeadings +
  "\x1b[0;32m#12\x1b[0m  Update seed list        enhancement    \x1b[38;5;242mabout 1 day ago\x1b[0m\n" +
  "\x1b[0;32m#7 \x1b[0m  Document crop rotation  documentation  \x1b[38;5;242mabout 8 days ago\x1b[0m\n";
export const legacyLabelTable = legacyHeadings +
  "\x1b[0;32m#12\x1b[0m  Update seed list        \x1b[38;2;162;238;239menhancement\x1b[0m    \x1b[38;5;242mabout 1 day ago\x1b[0m\n" +
  "\x1b[0;32m#7 \x1b[0m  Document crop rotation  \x1b[38;2;0;117;202mdocumentation\x1b[0m  \x1b[38;5;242mabout 8 days ago\x1b[0m\n";
export const legacyPipedTable = "12\tOPEN\tUpdate seed list\tenhancement\t2026-11-30T06:00:00Z\n" +
  "7\tOPEN\tDocument crop rotation\tdocumentation\t2026-11-23T06:00:00Z\n";
export const legacyEmptyMessage = "no issues match your search in example.invalid/garden\n";
