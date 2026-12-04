import { escape as e } from "./terminal.mjs";

const controls = s => s.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g,c=>`\\x${c.charCodeAt(0).toString(16).padStart(2,"0")}`);
const prose = s => `<p class="scenario-prose">${e(controls(s))}</p>`;
function output(value) {
  if (value===undefined) return '<span class="hint">Not asserted</span>';
  if (value==="") return '<span class="hint">Empty (0 bytes)</span>';
  const plain=value.replace(/\x1b\[[\d;:]*m/g,"");
  return `<pre>${e(controls(plain))}</pre>${plain===value?"":`<details class="scenario-ansi"><summary>Show styling escapes</summary><pre>${e(controls(value))}</pre></details>`}`;
}
function stepView(s,i,cited,open) {
  const n=i+1, route="gh "+s.route.join(" ");
  const field=(k,v)=>`<dt>${k}</dt><dd>${v}</dd>`;
  const flags=s.flags.map(group=>group.split("|").map(f=>`<code>${e(f)}</code>`).join(" or ")).join(", ");
  const streams=s.interaction ? field("Expected final screen",output(s.stdout===undefined && s.stderr===undefined ? undefined : (s.stdout??"")+(s.stderr??""))) :
    field("Expected stdout",output(s.stdout))+field("Expected stderr",output(s.stderr));
  return `<details class="scenario-step" data-expected-step="${n}"${open?" open":""}><summary><span><b>Step ${n}</b> · ${e(s.title || route)}</span>
    <small>${cited?'<span class="scenario-unmet">Not matched</span> · ':""}Expected exit ${s.exit}</small></summary>
    <dl>${s.example?field("Example command",`<code>${e(controls(s.example))}</code>`):""}
    ${field("Required route",`<code>${e(route)}</code>`)}${flags?field("Required flags",flags):""}
    ${streams}
    ${s.noRequests?field("API requests","None from this invocation. Separate discovery and verification reads are allowed."):""}
    ${s.request?field("Expected request",`<code>${e(s.request.name)}</code>${s.request.variables?`<pre>${e(JSON.stringify(s.request.variables,null,2))}</pre>`:""}`):""}
    ${s.colors?.length?field("Expected colors",s.colors.map(c=>`${e(c.text)}: <code>#${e(c.color)}</code>`).join(", ")):""}
    ${s.interaction?.length?field("Prompt sequence",`<ol>${s.interaction.map(p=>`<li>${p.screen!==undefined?output(p.screen):""}
      ${p.choices?.length?`<p>Choices: ${p.choices.map((v,j)=>e(v)+(j===(p.cursor??0)?" (selected)":"")).join(", ")}</p>`:""}
      <p>Expected input: ${p.answer===""?"<kbd>Enter</kbd>":`<code>${e(controls(p.answer))}</code>`}</p></li>`).join("")}</ol>`):""}</dl></details>`;
}
function preconditionsView(pre) {
  if (!pre) return "";
  const rows = [];
  if (pre.repository) {
    rows.push(`<dt>Repository</dt><dd><code>${e(pre.repository)}</code>${pre.colorLabels ? ' <span class="pre-tag">color_labels on</span>' : ""}</dd>`);
  }
  if (pre.permission) {
    rows.push(`<dt>Permission</dt><dd><code>${e(pre.permission)}</code></dd>`);
  }
  if (pre.branches?.length) {
    rows.push(`<dt>Git branches</dt><dd>${pre.branches.map(b => `<code class="pre-tag">${e(b)}</code>`).join(" ")}</dd>`);
  }
  if (pre.files?.length) {
    const list = pre.files.map(f => {
      const preview = f.content.length > 160 ? f.content.slice(0, 157) + "…" : f.content;
      return `<details class="pre-file"><summary><code>${e(f.path)}</code> <span class="pre-tag">${f.tracked ? "git tracked" : "local file"}</span></summary><pre>${e(controls(f.content))}</pre></details>`;
    }).join("");
    rows.push(`<dt>Files on disk</dt><dd>${list}</dd>`);
  }
  if (pre.records && Object.keys(pre.records).length) {
    const list = Object.entries(pre.records).map(([resource, items]) => {
      const entries = items.map(item => `<li><code>#${e(item.number)}</code> ${e(item.title ?? "")}${item.state ? ` <span class="pre-tag">${e(item.state)}</span>` : ""}</li>`).join("");
      return `<div class="pre-record-group"><strong>${e(resource)}</strong> (${items.length})<ul>${entries}</ul></div>`;
    }).join("");
    rows.push(`<dt>Mocked records</dt><dd>${list}</dd>`);
  }
  if (pre.assets) {
    const list = Object.entries(pre.assets).map(([file, uuid]) => `<li><code>${e(file)}</code> → <code>${e(uuid)}</code></li>`).join("");
    rows.push(`<dt>Upload assets</dt><dd><ul>${list}</ul></dd>`);
  }
  if (pre.assetErrors) {
    const list = Object.entries(pre.assetErrors).map(([file, err]) => `<li><code>${e(file)}</code> → HTTP ${e(err.status)}${err.retryAfter !== undefined ? ` (retry after ${e(err.retryAfter)}s)` : ""}</li>`).join("");
    rows.push(`<dt>Simulated upload errors</dt><dd><ul>${list}</ul></dd>`);
  }
  if (pre.issueFields?.length) {
    const list = pre.issueFields.map(f => `<li><strong>${e(f.name)}</strong> (<code>${e(f.key)}</code>): ${f.options.map(o => e(o)).join(", ")}</li>`).join("");
    rows.push(`<dt>Issue fields</dt><dd><ul>${list}</ul></dd>`);
  }
  if (!rows.length) return "";
  return `<section class="scenario-preconditions"><h4>Preconditions (Starting state)</h4><dl>${rows.join("")}</dl></section>`;
}
export function scenarioView(s, unmet) {
  if (!s.source) return prose(s.pending?"The runner has not recorded the scenario yet.":"No scenario definition or step expectations were saved for this trial.");
  return `<section class="scenario-task"><h4>Agent task</h4>${prose(s.prompt ?? "The original prompt was not recorded.")}</section>
    ${preconditionsView(s.preconditions)}
    ${s.criteria.length?`<section><h4>Grading criteria</h4>${s.criteria.map(prose).join("")}</section>`:""}
    ${s.effects?`<details class="scenario-effects"><summary>Expected side effects</summary>${prose(s.effects)}</details>`:""}
    ${s.outcome?`<section class="scenario-step"><h4>Graded mutation</h4><dl>
    <dt>Task</dt><dd>${e(s.outcome.operation)} ${e(s.outcome.resource)}${s.outcome.number===undefined?"":` #${e(s.outcome.number)}`} exactly ${e(s.outcome.count??1)} time(s)</dd>
    <dt>Final fields</dt><dd><pre>${e(JSON.stringify(s.outcome.fields,null,2))}</pre></dd>
    ${s.outcome.printField?`<dt>Output</dt><dd>Print the saved <code>${e(s.outcome.printField)}</code>. Supporting reads can use any valid route.</dd>`:""}
    ${s.outcome.uploads?`<dt>Uploads</dt><dd>${e(s.outcome.uploads.join(", "))}</dd>`:""}
    <dt>Feature adoption</dt><dd><code>${e(["gh",...s.outcome.route,...(s.outcome.flags??[])].join(" "))}</code> must cause the mutation and exit ${e(s.outcome.exit??0)}.</dd>
    </dl></section>`:""}
    ${s.steps.length?`<section><h4>Expected steps</h4><p class="hint">Checked in order${s.tty===null?"":s.tty?" in a terminal":" with piped output"}.${s.steps.some(step=>step.example)?" Example commands illustrate a route, not an exact command line.":""}</p>
    ${s.steps.map((step,i)=>{const cited=unmet.some(u=>u.number===i+1);return stepView(step,i,cited,cited || s.steps.length===1);}).join("")}</section>`:""}`;
}
