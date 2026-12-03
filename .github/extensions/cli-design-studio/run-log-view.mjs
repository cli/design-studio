import { escape as e } from "./terminal.mjs";
import { graderLabel, graderName } from "./eval-help.mjs";
import { scenarioView } from "./run-scenario-view.mjs";

const noun = (n,s) => `${n} ${s}${n===1?"":"s"}`;
const clock = ms => { const s = Math.max(0,Math.floor(ms/1000)); return `${Math.floor(s/60)}:${String(s%60).padStart(2,"0")}`; };
const marks = {
  ok:'<circle cx="8" cy="8" r="6.3"/><path d="m5 8 2 2 4-4.5"/>',
  bad:'<circle cx="8" cy="8" r="6.3"/><path d="m5.7 5.7 4.6 4.6m0-4.6-4.6 4.6"/>',
  waiting:'<circle cx="8" cy="8" r="6.3" stroke-dasharray="2.7 1.8"/><circle cx="8" cy="8" r=".7"/>',
  time:'<circle cx="8" cy="8" r="6.3"/><path d="M8 3.8v4.4l2.7 1.5"/>',
  group:'<path d="M3 2v8q0 3 3 3h4M3 5h2q2 0 3 3h2"/><circle cx="12" cy="13" r="1.4"/><circle cx="12" cy="8" r="1.4"/>',
};
const icon = name => `<svg class="log-icon" viewBox="0 0 16 16" aria-hidden="true">${marks[name]}</svg>`;
const button = (kind,value,label,attrs="") => `<button type="button" data-log-${kind}="${e(value)}" data-log-focus="${kind}-${e(value)}" ${attrs}>${label}</button>`;
const help = c => c.argv[0] === "help" || c.argv.some(a=>a==="--help"||a==="-h");
const bad = c => c.exit !== null && c.exit !== 0;
const quote = v => /^[\w./:=@,+-]+$/.test(v) ? v : `'${v.replaceAll("'","'\\''")}'`;
const invocation = c => ["gh",...c.argv.map(quote)].join(" ");
const inline = text => text.split(/(`[^`\n]+`)/).map(s=>s.length>2 && s.startsWith("`") && s.endsWith("`") ? `<code>${e(s.slice(1,-1))}</code>` : e(s)).join("");
const time = (start,c) => Number.isFinite(start) ? clock(c.startedAt-start) : "?";
const status = (c,live) => c.exit !== null ? `Exit ${c.exit}` : live && c.endedAt === null ? "Running" : "No exit recorded";
function keyLabel(c, seen) {
  const [family,action] = c.argv, resource = family === "pr" ? "pull request" : family;
  let title = `Ran ${["gh",...c.argv.slice(0,2)].join(" ")}`;
  if (help(c)) title = "Looked up command help";
  else if (action === "view" && ["issue","pr"].includes(family))
    title = `Read the ${resource}${c.argv.some((v,i)=>v==="--json=body" || v==="body" && c.argv[i-1]==="--json") ? " body" : ""}`;
  else if (action === "edit" && c.argv.some(v=>v==="--attach" || v.startsWith("--attach="))) title = "Ran the attachment edit";
  const repeat = seen.has(title); seen.add(title);
  return title + (repeat ? " again" : "");
}
function streamView(label, stream) {
  const size = noun(stream.bytes,"byte");
  if (!stream.text && !stream.truncated && !stream.pending)
    return `<div class="log-empty-stream"><b>${label}</b> ${stream.bytes?"No printable text":"No output"} <small>${size}</small></div>`;
  return `<div class="log-console"><div><b>${label}</b><small>${size}</small></div>${stream.text ? `<pre>${e(stream.text)}</pre>` : ""}
    ${stream.truncated || stream.pending ? `<p>${stream.truncated?"Output preview truncated.":"Waiting for a complete line."}</p>` : ""}</div>`;
}
function row(c, start, live, title = "") {
  const kind = c.exit === null ? "waiting" : bad(c) ? "bad" : "ok", cmd = invocation(c), key = e(c.id);
  return `<details class="log-event" data-log-key="cmd-${key}"><summary data-log-focus="cmd-${key}"><time>${time(start,c)}</time>
    <span class="log-node ${kind}">${icon(kind)}</span><span class="log-cmd">${title?`<strong>${e(title)}</strong>`:""}<code>${e(cmd)}</code></span>
    <span class="log-exit ${kind}">${e(status(c,live))}</span><span class="log-chevron" aria-hidden="true">›</span></summary>
    <div class="log-streams">${bad(c)?streamView("stderr",c.stderr)+streamView("stdout",c.stdout):streamView("stdout",c.stdout)+streamView("stderr",c.stderr)}</div></details>`;
}
function grouped(commands,start,live) {
  const groups = [];
  for (const c of commands) {
    const kind = help(c) ? "help" : bad(c) && c.stderr.text && !c.stderr.truncated ? "error" : "";
    const last = groups.at(-1), compatible = kind && kind === last?.kind && c.exit === last.calls[0].exit &&
      (kind !== "error" || c.stderr.text === last.calls[0].stderr.text);
    if (compatible) last.calls.push(c); else groups.push({ kind, calls:[c] });
  }
  return groups.map(({kind,calls}) => {
    const first = calls[0];
    if (calls.length === 1) return row(first,start,live);
    const key = e(first.id), mark = bad(first) ? "bad" : "group";
    return `<details class="log-event log-group" data-log-key="group-${key}"><summary data-log-focus="group-${key}"><time>${time(start,first)}</time>
      <span class="log-node ${mark}">${icon(mark)}</span><span class="log-cmd"><strong>${kind==="help"?noun(calls.length,"help lookup"):`${calls.length} commands with the same error`}</strong>
      <code>${e([...new Set(calls.map(c=>["gh",...c.argv.slice(0,2)].join(" ")))].slice(0,3).join(" · "))}</code></span>
      <span class="log-exit ${mark}">${calls.length} × ${e(status(first,live).toLowerCase())}</span><span class="log-chevron" aria-hidden="true">›</span></summary>
      <div class="log-members">${calls.map(c=>row(c,start,live)).join("")}</div></details>`;
  }).join("");
}
function finding(r, compact) {
  const t = r.timeline, live = r.status==="running", failed = t.graders.filter(g=>g.passed===false);
  const kind = live || r.status==="unconfirmed" ? "waiting" : r.status==="passed" ? "ok" : "bad";
  const name = g => graderName(g.name);
  const heading = live ? "Trial in progress" : failed.length ? `${name(failed[0])} failed` :
    ({passed:t.graders.length?"All graders passed":"Trial passed",failed:"Trial failed",error:"Trial was not graded",unconfirmed:"Completion is unconfirmed"})[r.status] ?? r.status;
  const reasons = failed.map(g=>g.evidence.replace(/(?:^|\n)\s*Verdict:\s*(?:PASS|FAIL)\s*$/i,"").trim()).filter(Boolean);
  const last = t.commands.at(-1), latest = !last ? "Waiting for the first command." : last.endedAt === null ?
    "Following the active command." : `Latest command: ${invocation(last).slice(0,100)} (${status(last,true).toLowerCase()}). Grading is pending.`;
  const message = live ? latest :
    reasons[0] || t.error || (r.status==="unconfirmed" ? "The runner did not confirm a final result." : "");
  const grades = t.graders.map(g=>`<span class="log-grade ${g.passed?"ok":"bad"}">${icon(g.passed?"ok":"bad")}${graderLabel(g.name,g.passed?" passed":" failed",name(g))}</span>`).join("");
  const sentences = message.split(/(?<=[.!?])\s+(?=[A-Z])/u);
  if(sentences.length>1 && /^The agent (?:did not|didn’t|failed to) (?:clearly |fully )?(?:satisfy|complete|fulfill) the (?:request|task)\.$/i.test(sentences[0])) sentences.shift();
  const first = sentences[0];
  const excerpt = message.length<=230 ? message : first.length<=300 ? first : first.slice(0,297).replace(/\s+\S*$/,"")+"…";
  const full = reasons.length>1 ? failed.map(g=>`${name(g)}: ${g.evidence}`).join("\n\n") : message;
  const steps=t.unmetSteps ?? [];
  const expectation=steps.length ? steps.map(s=>button("step",String(s.number),`View expected step ${e(s.number)}: <code>${e(["gh",...s.route].join(" "))}</code> · exit ${e(s.exit)}`)).join(" ") :
    failed.length ? button("tab","scenario","View eval scenario") : "";
  return `<section class="log-finding ${kind}${compact?" compact":""}"><span class="log-symbol">${icon(kind)}</span><div><h3>${e(heading)}</h3>
    ${!compact && message ? `<p>${inline(excerpt)}</p>` : ""}
    ${expectation?`<div class="log-expect-links">${expectation}</div>`:""}
    ${full && (compact || full!==excerpt) ? `<details data-log-key="reason"><summary data-log-focus="reason">Full ${t.error?"diagnostic":"finding"}</summary><pre>${e(full)}</pre></details>` : ""}</div></section>
    ${grades ? `<div class="log-grades"><span>Graders</span>${grades}</div>`:""}`;
}

function evidenceView(run) {
  const findings = (run.graders ?? []).filter(g => g.evidence).map(g =>
    `<details><summary>${e(graderName(g.graderType ?? g.name))} · ${g.passed ? "Passed" : "Failed"}</summary><pre>${e(g.evidence)}</pre></details>`).join("");
  const diagnostic = run.error || (!findings && run.verdict?.evidence);
  return [diagnostic && `<h4>Run diagnostic</h4><pre>${e(diagnostic)}</pre>`,
    findings && `<h4>Grader findings</h4>${findings}`,
    run.evidence && `<h4>Executor evidence</h4><pre>${e(JSON.stringify(run.evidence,null,2))}</pre>`,
    run.journals?.length && `<h4>Cleanup journals</h4><pre>${e(JSON.stringify(run.journals,null,2))}</pre>`].filter(Boolean).join("") ||
    "<p>No evidence was saved for this trial.</p>";
}

export function runLogViewer(root, read, readResult, readScenario, designTitle, options = {}) {
  let data, tab=options.tab ?? "summary", filter=options.filter ?? "key", all=false, following=true, lastBody, lastRaw, pending=false, finished=false;
  let loadingEvidence=false, evidenceReady=false;
  let scenario, renderedFor, loadingScenario=false, scenarioError=false, targetStep=options.expectedStep;
  const get = selector => root.querySelector(selector);
  root.innerHTML = `<header class="log-head" hidden><h3 id="log-scenario"></h3><p id="log-meta"></p></header>
    <div class="log-tabs" role="group" aria-label="Run detail views">${button("tab","summary","Summary")}${button("tab","scenario","Scenario")}${button("tab","raw",'Raw log <small id="log-count"></small>')}${button("tab","evidence","Evidence")}
    <span class="log-clock">${icon("time")} <span></span></span></div>
    <p id="run-log-status" role="status">Loading run details…</p>
    <div class="log-options"><label class="log-follow"><input id="run-log-follow" type="checkbox" checked> Follow output</label></div>
    <div id="log-summary" tabindex="0" aria-label="Parsed command timeline"></div>
    <section id="log-expectations" tabindex="0" aria-label="Eval scenario" hidden></section>
    <pre id="run-log-output" tabindex="0" aria-label="Runner stdout and stderr" hidden></pre>
    <section id="log-evidence" tabindex="0" aria-label="Saved run evidence" hidden></section>
    <div class="log-foot"><span id="log-caption"></span><span id="log-range"></span></div>`;
  const summary=get("#log-summary"),raw=get("#run-log-output"),facts=get("#log-evidence"),follow=get("#run-log-follow");
  const expectations=get("#log-expectations");
  function showStep() {
    if(tab!=="scenario" || !targetStep || !scenario || scenario.pending)return;
    const node=expectations.querySelector(`[data-expected-step="${targetStep}"]`);
    targetStep=undefined;
    if(node){ node.open=true; node.querySelector("summary").focus({preventScroll:true}); node.scrollIntoView({block:"start"}); }
  }
  function scenarioCaption() {
    get("#log-caption").textContent=({fixture:"Saved trial definition",trajectory:"Recorded trial stimulus",evidence:"Recorded grader expectations"})[scenario?.source] ?? "Eval scenario";
    get("#log-range").textContent=scenario?.revision ? `Expectations from revision ${scenario.revision}` : "";
  }
  function displayScenario() {
    const unmet=data.timeline.unmetSteps ?? [], key=JSON.stringify(unmet);
    if(renderedFor!==key) {
      const open=[...expectations.querySelectorAll("[data-expected-step][open]")].map(n=>n.dataset.expectedStep);
      const effectsOpen=expectations.querySelector(".scenario-effects")?.open;
      expectations.innerHTML=scenarioView(scenario,unmet);
      for(const n of open)expectations.querySelector(`[data-expected-step="${n}"]`)?.setAttribute("open","");
      if(effectsOpen)expectations.querySelector(".scenario-effects")?.setAttribute("open","");
      renderedFor=key;
    }
    if(tab==="scenario"){scenarioCaption();showStep();}
  }
  async function loadScenario() {
    if(loadingScenario || scenarioError)return;
    if(scenario && !scenario.pending){displayScenario();return;}
    loadingScenario=true;
    const wasRunning=data.status==="running";
    if(!scenario)expectations.textContent="Loading the eval scenario…";
    try {
      const saved=await readScenario();
      if(!root.isConnected)return;
      if(!scenario || !saved.pending)renderedFor=undefined;
      scenario=saved;
      displayScenario();
    } catch(err) {
      scenarioError=true;
      if(root.isConnected)expectations.innerHTML=`<p role="alert">Could not read the eval scenario: ${e(err.message)}</p>${button("retry","scenario","Retry")}`;
    } finally {
      loadingScenario=false;
      if(root.isConnected && tab==="scenario" && wasRunning && data.status!=="running" && scenario?.pending && !scenarioError)void loadScenario();
    }
  }
  async function loadEvidence() {
    if (loadingEvidence || evidenceReady) return;
    if (data.status==="running") { facts.textContent="Evidence is saved when the trial finishes."; return; }
    loadingEvidence=true; facts.textContent="Loading saved evidence…";
    try {
      const run=await readResult();
      if (root.isConnected) { facts.innerHTML=evidenceView(run); evidenceReady=true; }
    } catch (err) {
      if (root.isConnected) facts.innerHTML=`<p role="alert">Could not read the evidence: ${e(err.message)}</p>${button("retry","evidence","Retry")}`;
    } finally { loadingEvidence=false; }
  }
  function draw(force=false) {
    if (!data) return;
    const t=data.timeline, live=data.status==="running", start=Date.parse(t.started);
    const end=live ? Date.now() : Date.parse(t.finished ?? data.lines.at(-1)?.split(" ")[0]);
    get("#log-scenario").textContent=data.scenario;
    get(".log-head").hidden=false;
    get("#log-meta").textContent=[designTitle,({design:"Design target",ghmock:"Implementation target",live:"Live GitHub"})[t.backend],`Revision ${data.revision}`,t.model].filter(Boolean).join(" · ");
    get(".log-clock span").textContent=Number.isFinite(end-start)?`${clock(end-start)} ${live?"elapsed":data.status==="unconfirmed"?"recorded":"total"}`:"Duration unavailable";
    get("#log-count").textContent=noun(data.sequence,"line"); get("#log-count").hidden=data.rawAvailable===false;
    const statusText=[live?"Running · updating live":data.status,data.warning,t.warning].filter(Boolean).join(" · ");
    const statusNode=get("#run-log-status"); statusNode.textContent=statusText; statusNode.classList.toggle("sr",!data.warning&&!t.warning);
    for (const b of root.querySelectorAll(".log-tabs [data-log-tab]")) b.setAttribute("aria-pressed",String(b.dataset.logTab===tab));
    summary.hidden=tab!=="summary"; raw.hidden=tab!=="raw"; facts.hidden=tab!=="evidence"; expectations.hidden=tab!=="scenario";
    get(".log-options").hidden=!live || !["summary","raw"].includes(tab); follow.checked=following;
    if(tab==="scenario") {scenarioCaption();void loadScenario();return;}
    if (tab==="evidence") {
      get("#log-caption").textContent="Saved run evidence"; get("#log-range").textContent="";
      void loadEvidence(); return;
    }
    if(tab==="raw") {
      if(lastRaw!==data.sequence || force) {
        const top=raw.scrollTop;
        raw.textContent=data.lines.join("\n") || (data.warning || (live?"Waiting for runner output…":"The runner produced no output."));
        raw.scrollTop=following?raw.scrollHeight:top;lastRaw=data.sequence;
      }
      get("#log-caption").textContent=data.omitted?`${noun(data.omitted,"earlier line")} omitted from this tail.`:"Original runner stdout and stderr";
      get("#log-range").textContent=data.rawAvailable===false?"Unavailable":noun(data.lines.length,"retained line");return;
    }
    const commands=t.commands, failures=commands.filter(bad), keys=new Set(t.keyIds);
    const selected=live||filter==="all"?commands:filter==="failed"?failures:commands.filter(c=>keys.has(c.id));
    const limit=live||all||filter==="key"?selected.length:filter==="failed"?3:20, shown=selected.slice(0,limit);
    const toggle=(v,label)=>button("filter",v,label,`aria-pressed="${v===filter}"`);
    const filters=`<div class="log-filters" role="group" aria-label="Command filter">${toggle("key","Key events")}${toggle("all",`All ${commands.length}`)}${toggle("failed",`Failed ${failures.length}`)}</div>`;
    const seen=new Set(),rows=live||filter==="all"?grouped(shown,start,live):shown.map(c=>row(c,start,false,filter==="key"?keyLabel(c,seen):"")).join("");
    const empty=live?"No commands yet.":commands.length?"No commands exited nonzero. Graders evaluate the whole trial.":
      "No structured commands were recorded."+(data.rawAvailable===false?"":" The Raw log may have more detail.");
    const body=`<div class="log-verdict">${finding(data,!live&&filter==="failed")}</div><section class="log-activity"><div class="log-tbar"><h3>Command timeline</h3>${live?"":filters}</div>
      ${shown.length?`<div class="log-columns"><span>Elapsed</span><span>Command result</span></div>${rows}`:`<p class="log-no-events">${e(empty)}</p>`}</section>`;
    // Keep an inspected command, keyboard focus and the reader's scroll
    // position when more output arrives for this same trial.
    if(body!==lastBody||force) {
      const top=summary.scrollTop, focus=document.activeElement?.closest("[data-log-focus]")?.dataset.logFocus;
      const open=[...summary.querySelectorAll("details[open]")].map(d=>d.dataset.logKey);
      summary.innerHTML=body;
      for(const k of open) summary.querySelector(`[data-log-key="${CSS.escape(k)}"]`)?.setAttribute("open","");
      if(focus)root.querySelector(`[data-log-focus="${CSS.escape(focus)}"]`)?.focus({preventScroll:true});
      summary.scrollTop=live&&following?summary.scrollHeight:top;lastBody=body;
    }
    get("#log-caption").textContent=t.omitted?`${noun(t.omitted,"command")} omitted from the timeline.`:"Times from run start";
    get("#log-range").innerHTML=shown.length<selected.length?button("more","all",`Show all ${selected.length}${filter==="failed"?" failed":""} commands →`):
      e(live?`${noun(commands.length,"command")} so far`:`${shown.length} of ${commands.length} commands shown`);
  }
  root.addEventListener("click",ev=>{
    const b=ev.target.closest("button");
    if(!b) {
      if(ev.target.closest("summary")&&data?.status==="running") { following=false;follow.checked=false; }
      return;
    }
    const d=b.dataset;
    if(d.logTab) {
      tab=d.logTab;targetStep=undefined;
      if(!b.closest(".log-tabs"))get(`.log-tabs [data-log-tab="${tab}"]`)?.focus({preventScroll:true});
    }
    else if(d.logStep) {targetStep=Number(d.logStep);tab="scenario";get('.log-tabs [data-log-tab="scenario"]').focus({preventScroll:true});}
    else if(d.logRetry==="scenario") {ev.stopPropagation();scenarioError=false;void loadScenario();return;}
    else if(d.logRetry==="evidence") { ev.stopPropagation(); void loadEvidence(); return; }
    else if(d.logFilter){filter=d.logFilter;all=false;summary.scrollTop=0;}
    else if(d.logMore)all=true;
    else return;
    ev.stopPropagation();draw(true);
  });
  follow.addEventListener("change",()=>{following=follow.checked;const box=tab==="raw"?raw:summary;if(following)box.scrollTop=box.scrollHeight;});
  for(const box of [raw,summary])box.addEventListener("scroll",()=>{
    if(!box.hidden && box.scrollTop+box.clientHeight+4<box.scrollHeight) {following=false;follow.checked=false;}
  });
  return async function refresh() {
    if(pending||finished||!root.isConnected)return;
    pending=true;
    try {
      const next=await read();
      if(!root.isConnected||!root.closest("dialog")?.open)return;
      const returnToVerdict=data?.status==="running" && next.status!=="running" && following && tab==="summary";
      data=next;finished=next.status!=="running";draw();
      if(returnToVerdict)summary.scrollTop=0;
    } catch(err) {
      if(!root.isConnected)return;
      const status=get("#run-log-status");status.classList.remove("sr");status.textContent=`Could not read run details: ${err.message}`;
      finished=err.status===404;
    } finally {pending=false;}
  };
}
