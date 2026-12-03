import { escape } from "./terminal.mjs";

const keyword = /^([ \t]*)((?:Given|When|Then|And|But|\*)(?=[ \t]|$)|(?:Feature|Rule|Background|Scenario(?: Outline| Template)?|Examples?):)/i;

function highlight(value) {
  let delimiter;
  return value.split("\n").map(line => {
    const trimmed = line.trim();
    if (delimiter) {
      if (trimmed === delimiter) delimiter = undefined;
      return escape(line);
    }
    delimiter = /^("""|```)/.exec(trimmed)?.[1];
    const match = keyword.exec(line);
    if (!match) return escape(line);
    return `${match[1]}<span class="gherkin-keyword">${escape(match[2])}</span>${escape(line.slice(match[0].length))}`;
  }).join("\n");
}

// The textarea owns editing, selection, undo and form submission. The layer
// behind it only paints text, including when a suspended draft is restored.
export function updateCriteriaEditor(input) {
  if (!input) return;
  let mirror = input.previousElementSibling;
  if (!input.parentElement.classList.contains("criteria-editor")) {
    const wrapper = document.createElement("span");
    wrapper.className = "criteria-editor";
    mirror = document.createElement("span");
    mirror.className = "criteria-ink code";
    mirror.setAttribute("aria-hidden", "true");
    input.before(wrapper);
    wrapper.append(mirror, input);
    input.addEventListener("scroll", () => mirror.scrollTo(input.scrollLeft, input.scrollTop));
  }
  if (mirror.textContent !== input.value) mirror.innerHTML = highlight(input.value);
  mirror.scrollTo(input.scrollLeft, input.scrollTop);
}
