"use strict";

/*
 * Expense Check pages. Everything shown is built with createElement and
 * textContent: user text and model output are never inserted as HTML.
 */

const STATUS = {
  draft: { label: "Draft", tone: "draft" },
  submitted: { label: "Waiting for review", tone: "review" },
  approved: { label: "Approved", tone: "ok" },
  returned: { label: "Returned", tone: "breach" },
};

/* Labels match app/policy.json; refreshed from /api/policy when a page loads. */
const CATEGORY = {
  meal: "Meal",
  entertainment: "Client entertainment",
  taxi: "Taxi",
  flight: "Flight",
  hotel: "Hotel",
  car_rental: "Car rental",
  fuel: "Fuel",
  parking: "Parking",
  training: "Training",
  supplies: "Office supplies",
  phone: "Phone and internet",
  gift: "Client gift",
  personal: "Personal",
  other: "Other",
};

const EXAMPLE = [
  "Dinner for 3, 620 SAR, no receipt",
  "Airport taxi 85 SAR, receipt attached",
  "Hotel 2 nights, 1300 SAR",
].join("\n");

const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/* DOM helpers */

function h(tag, props, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === "className") node.className = value;
    else if (key === "text") node.textContent = value;
    else node.setAttribute(key, value === true ? "" : String(value));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function svg(viewBox, size, parts) {
  const ns = "http://www.w3.org/2000/svg";
  const root = document.createElementNS(ns, "svg");
  root.setAttribute("viewBox", viewBox);
  root.setAttribute("width", size);
  root.setAttribute("height", size);
  root.setAttribute("aria-hidden", "true");
  for (const [tag, attrs] of parts) {
    const el = document.createElementNS(ns, tag);
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
    root.append(el);
  }
  return root;
}

function tickIcon(size, fill, stroke) {
  return svg("0 0 18 18", size, [
    ["circle", { cx: 9, cy: 9, r: 9, fill }],
    ["path", { d: "M5 9.2l2.6 2.6L13 6.4", fill: "none", stroke, "stroke-width": 2, "stroke-linecap": "round", "stroke-linejoin": "round" }],
  ]);
}

function spinnerIcon() {
  const icon = svg("0 0 18 18", 18, [
    ["circle", { cx: 9, cy: 9, r: 7, fill: "none", stroke: "#D9DEE4", "stroke-width": 2.5 }],
    ["path", { d: "M9 2a7 7 0 0 1 7 7", fill: "none", stroke: "#3138D6", "stroke-width": 2.5, "stroke-linecap": "round" }],
  ]);
  icon.classList.add("spinner");
  return icon;
}

function pendingIcon() {
  return svg("0 0 18 18", 18, [["circle", { cx: 9, cy: 9, r: 7, fill: "none", stroke: "#D9DEE4", "stroke-width": 2.5 }]]);
}

function tearEdge() {
  const ns = "http://www.w3.org/2000/svg";
  const root = document.createElementNS(ns, "svg");
  root.setAttribute("class", "receipt-tear");
  root.setAttribute("viewBox", "0 0 120 12");
  root.setAttribute("preserveAspectRatio", "none");
  root.setAttribute("aria-hidden", "true");
  const points = ["0,0", "120,0", "120,4"];
  for (let x = 115; x >= 0; x -= 5) points.push(`${x},${points.length % 2 ? 12 : 4}`);
  const polygon = document.createElementNS(ns, "polygon");
  polygon.setAttribute("points", points.join(" "));
  polygon.setAttribute("fill", "#FFFFFF");
  root.append(polygon);
  return root;
}

function show(node, message) {
  node.textContent = message || "";
  node.hidden = !message;
}

function restartAnimation(node, className) {
  node.classList.remove(className);
  void node.offsetWidth;
  node.classList.add(className);
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, reduceMotion ? 0 : ms));

/* Formatting */

function money(amount) {
  return Number(amount).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function plural(count, word) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function parseDate(value) {
  if (!value) return null;
  const text = /[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value}Z`;
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : date;
}

function relativeTime(value) {
  const date = parseDate(value);
  if (!date) return "";
  const minutes = Math.round((Date.now() - date.getTime()) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

function shortDate(value) {
  const date = parseDate(value);
  return date ? date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "";
}

function flagMessage(flag) {
  return String(flag.message || "").replace(/^[A-Z]+-\d+:\s*/, "");
}

function details(line) {
  const parts = [];
  if (line.people > 1) parts.push(`${line.people} people`);
  if (line.nights > 1) parts.push(line.category === "car_rental" ? `${line.nights} days` : `${line.nights} nights`);
  return parts.join(", ");
}

function issues(claim) {
  const v = claim.violation_count || 0;
  const r = claim.review_count || 0;
  if (v) return { tone: "breach", short: plural(v, "violation"), long: `${plural(v, "violation")}, ${r} for review` };
  if (r) return { tone: "review", short: `${r} for review`, long: `0 violations, ${r} for review` };
  return { tone: "ok", short: "No issues", long: "No issues found" };
}

/* The claim sheet */

function pill(status, isNew) {
  const meta = STATUS[status] || STATUS.draft;
  return h("span", { className: `pill pill--${meta.tone}${isNew ? " is-new" : ""}`, text: meta.label });
}

function lineRow(line, index) {
  const hasReceiptFlag = line.flags.some((f) => f.rule_id === "RCPT-01");
  const receipt = line.has_receipt ? "Yes" : hasReceiptFlag ? "Missing" : "None";
  const sub = [CATEGORY[line.category] || line.category, details(line), line.has_receipt ? "with receipt" : `receipt ${receipt.toLowerCase()}`]
    .filter(Boolean).join(", ");

  const notes = h("div", { className: "line-notes" });
  for (const flag of line.flags) {
    const tone = flag.severity === "review" ? "review" : "violation";
    notes.append(h("p", { className: `flag flag--${tone}` },
      h("span", { className: "tag", text: flag.rule_id }),
      h("span", { text: flagMessage(flag) })));
  }
  if (!line.flags.length) {
    notes.append(h("p", { className: "clear" }, tickIcon(16, "#E6F3EC", "#1D7048"), "Within policy"));
  }

  const row = h("div", { className: "line" },
    h("div", { className: "lg" },
      h("span", { className: "line-desc" }, line.description, h("span", { className: "line-sub", text: sub })),
      h("span", { className: "line-muted wide-only", text: CATEGORY[line.category] || line.category }),
      h("span", { className: "line-muted wide-only", text: details(line) }),
      h("span", { className: `wide-only ${hasReceiptFlag ? "line-missing" : line.has_receipt ? "" : "line-muted"}`, text: receipt }),
      h("span", { className: "amount num", text: money(line.amount) })),
    notes);
  row.style.animationDelay = `${120 + index * 130}ms`;
  return row;
}

function decisionNote(claim) {
  const decisions = claim.decisions || [];
  const latest = decisions[decisions.length - 1];
  if (!latest) return null;
  if (latest.decision === "approve") {
    const reason = latest.comment ? `: ${latest.comment}` : ".";
    return h("p", { className: "verdict verdict--ok", text: `Approved on ${shortDate(latest.decided_at)}${reason}` });
  }
  return h("p", { className: "verdict verdict--breach", text: `Returned on ${shortDate(latest.decided_at)}: ${latest.comment}` });
}

function replacesNote(claim) {
  const original = claim.replaces;
  if (!original) return null;
  const when = shortDate(original.returned_at);
  const comment = original.returned_comment
    ? ` It was returned${when ? ` on ${when}` : ""} with the comment: “${original.returned_comment}”`
    : "";
  return h("p", { className: "replaces" }, h("strong", { text: `Resubmission of claim ${original.id}.` }), comment);
}

function renderSheet(claim, options) {
  const opts = options || {};
  const count = issues(claim);
  const meta = [claim.submitted_by || "Unnamed", opts.when ? `sent ${opts.when}` : "", `policy ${claim.policy_version}`]
    .filter(Boolean).join(", ");

  const sheet = h("article", { className: "sheet", "aria-label": `Claim ${claim.id}` },
    h("div", { className: "sheet-head" },
      h("div", {},
        h("p", { className: "sheet-title num", text: `Claim ${claim.id}` }),
        h("p", { className: "sheet-meta", text: meta })),
      pill(claim.status)),
    replacesNote(claim),
    h("div", { className: "lg lg-head", "aria-hidden": "true" },
      h("span", { text: "Description" }),
      h("span", { className: "wide-only", text: "Category" }),
      h("span", { className: "wide-only", text: "Details" }),
      h("span", { className: "wide-only", text: "Receipt" }),
      h("span", { className: "amount", text: "Amount" })),
    claim.lines.map(lineRow),
    h("div", { className: "sheet-foot" },
      h("span", { className: `counts counts--${count.tone}`, text: count.long }),
      h("span", { className: "total num" }, money(claim.total), " ", h("small", { text: "SAR" }))),
    h("div", { className: "summary" },
      h("h3", { text: "Summary" }),
      h("p", { text: claim.summary }),
      h("p", { className: "summary-note", text: "Written by the model from the flags above. The flags come from the policy, not the model." })),
    decisionNote(claim));

  return h("div", { className: `receipt${opts.fresh ? " is-fresh" : ""}` }, sheet, tearEdge());
}

function replacePill(slot, status) {
  const old = slot.querySelector(".pill");
  if (old) old.replaceWith(pill(status, true));
}

/* API */

class ApiError extends Error {
  constructor(status, detail) {
    super(detail || "The request failed.");
    this.status = status;
    this.detail = detail || "";
  }
}

async function requestJSON(url, options) {
  let response;
  try {
    response = await fetch(url, options);
  } catch (error) {
    throw new ApiError(0, "");
  }
  if (!response.ok) throw new ApiError(response.status, await readDetail(response));
  return response.json();
}

async function readDetail(response) {
  try {
    const body = await response.json();
    if (typeof body.detail === "string") return body.detail;
    if (Array.isArray(body.detail) && body.detail[0] && body.detail[0].msg) return body.detail[0].msg;
  } catch (error) { /* no JSON body */ }
  return "";
}

function postJSON(url, payload) {
  return requestJSON(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
}

const api = {
  check: (text, submittedBy, replacesId) => postJSON("/api/claims/check", {
    text, submitted_by: submittedBy, replaces_id: replacesId || null,
  }),
  mine: (name) => requestJSON(`/api/claims?submitted_by=${encodeURIComponent(name)}`),
  submit: (id) => postJSON(`/api/claims/${id}/submit`, {}),
  claim: (id) => requestJSON(`/api/claims/${id}`),
  queue: () => requestJSON("/api/claims?status=submitted"),
  decide: (id, decision, comment) => postJSON(`/api/claims/${id}/decision`, { decision, comment }),
  policy: () => requestJSON("/api/policy"),
};

function errorMessage(error) {
  if (error instanceof ApiError) {
    if (error.status === 0) return "Could not reach the server. Is it running?";
    if (error.status === 502) return "The model did not respond. Try again in a moment.";
    if (error.status === 409) return "This claim was already decided.";
    if (error.detail) return error.detail;
  }
  return "Something went wrong. Try again.";
}

/* Staff page */

function initStaffPage() {
  const form = document.getElementById("check-form");
  const name = document.getElementById("your-name");
  const text = document.getElementById("expenses");
  const checkButton = document.getElementById("check-button");
  const checkError = document.getElementById("check-error");
  const steps = document.getElementById("check-steps");
  const empty = document.getElementById("claim-empty");
  const emptyTitle = document.getElementById("empty-title");
  const emptyBody = document.getElementById("empty-body");
  const slot = document.getElementById("claim-slot");
  const actions = document.getElementById("claim-actions");
  const sendButton = document.getElementById("send-button");
  const claimError = document.getElementById("claim-error");
  const confirm = document.getElementById("claim-confirm");

  const banner = document.getElementById("resubmit-banner");
  const bannerTitle = document.getElementById("resubmit-title");
  const bannerComment = document.getElementById("resubmit-comment");
  const mine = document.getElementById("mine");
  const mineList = document.getElementById("mine-list");
  const mineEmpty = document.getElementById("mine-empty");

  const STEP_LABELS = ["Reading your lines", "Checking against the policy", "Writing a summary for your manager"];
  const NAME_KEY = "expense-check-name";
  let claim = null;
  let busy = false;
  let resubmitting = null;
  let nameTimer = null;

  function remember(value) {
    try { localStorage.setItem(NAME_KEY, value); } catch (error) { /* storage unavailable */ }
  }

  function remembered() {
    try { return localStorage.getItem(NAME_KEY) || ""; } catch (error) { return ""; }
  }

  function mineItem(item) {
    const node = h("li", { className: "mine-item" },
      h("div", { className: "mine-row" },
        h("span", { className: "mine-name num", text: `Claim ${item.id}` }),
        pill(item.status)),
      h("div", { className: "mine-row" },
        h("span", { className: "mine-meta num", text: `${money(item.total)} SAR` }),
        h("span", { className: "mine-meta", text: relativeTime(item.created_at) })));

    if (item.status === "returned" && item.replaced_by_id) {
      node.append(h("p", { className: "mine-note mine-note--muted", text: `Resubmitted as claim ${item.replaced_by_id}.` }));
    } else if (item.status === "returned") {
      node.append(h("p", { className: "mine-note mine-note--breach", text: `Your manager: “${item.decision_comment}”` }));
      const fix = h("button", { className: "button button--secondary", type: "button", text: "Fix and resubmit" });
      fix.addEventListener("click", () => startResubmit(item));
      node.append(fix);
    } else if (item.status === "approved" && item.decision_comment) {
      node.append(h("p", { className: "mine-note mine-note--muted", text: `Approved with a reason: “${item.decision_comment}”` }));
    }
    return node;
  }

  async function loadMine() {
    const who = name.value.trim();
    if (!who) {
      mine.hidden = true;
      return;
    }
    try {
      const items = (await api.mine(who)).filter((item) => item.status !== "draft");
      mineList.replaceChildren(...items.map(mineItem));
      mineEmpty.hidden = items.length > 0;
      mine.hidden = false;
    } catch (error) {
      mine.hidden = true;
    }
  }

  function setResubmit(original) {
    resubmitting = original;
    banner.hidden = !original;
    if (original) {
      bannerTitle.textContent = `Resubmitting claim ${original.id}`;
      bannerComment.textContent = original.comment ? `Your manager: “${original.comment}”` : "";
      bannerComment.hidden = !original.comment;
    }
    checkButton.textContent = original ? "Check fixed claim" : "Check claim";
  }

  async function startResubmit(item) {
    show(checkError, "");
    try {
      const detail = await api.claim(item.id);
      text.value = detail.raw_text || "";
      setResubmit({ id: item.id, comment: item.decision_comment });
      form.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
      text.focus();
    } catch (error) {
      show(checkError, errorMessage(error));
    }
  }

  function renderSteps(active) {
    steps.replaceChildren(...STEP_LABELS.map((label, i) => {
      const state = i < active ? "is-done" : i === active ? "is-active" : "";
      const icon = i < active ? tickIcon(18, "#1D7048", "#FFFFFF") : i === active ? spinnerIcon() : pendingIcon();
      return h("li", { className: `step ${state}` }, icon, h("span", { text: label }));
    }));
  }

  function setEmpty(checking) {
    empty.classList.toggle("is-busy", checking);
    emptyTitle.textContent = checking ? "Checking your claim" : "Your checked claim will appear here";
    emptyBody.textContent = checking
      ? "This takes a few seconds."
      : "Each line comes back with its category, the rule it breaks if any, and a summary for your manager.";
  }

  function invalid(field, on) {
    if (on) field.setAttribute("aria-invalid", "true");
    else field.removeAttribute("aria-invalid");
  }

  async function check(event) {
    event.preventDefault();
    if (busy) return;
    const who = name.value.trim();
    const what = text.value.trim();
    invalid(name, !who);
    invalid(text, !what);
    if (!who || !what) {
      show(checkError, !who ? "Add your name so your manager knows whose claim this is." : "Add at least one expense to check.");
      (!who ? name : text).focus();
      return;
    }

    busy = true;
    show(checkError, "");
    checkButton.disabled = true;
    checkButton.textContent = "Checking…";
    steps.hidden = false;
    renderSteps(0);
    setEmpty(true);
    const timers = [setTimeout(() => renderSteps(1), 900), setTimeout(() => renderSteps(2), 1900)];

    try {
      remember(who);
      claim = await api.check(what, who, resubmitting ? resubmitting.id : null);
      timers.forEach(clearTimeout);
      renderSteps(3);
      await wait(350);
      empty.hidden = true;
      slot.replaceChildren(renderSheet(claim, { fresh: true }));
      actions.hidden = false;
      sendButton.hidden = false;
      sendButton.disabled = false;
      sendButton.textContent = "Send to manager";
      show(claimError, "");
      confirm.hidden = true;
    } catch (error) {
      timers.forEach(clearTimeout);
      show(checkError, errorMessage(error));
      setEmpty(false);
    } finally {
      busy = false;
      steps.hidden = true;
      checkButton.disabled = false;
      checkButton.textContent = resubmitting ? "Check fixed claim" : "Check claim";
    }
  }

  async function send() {
    if (!claim) return;
    sendButton.disabled = true;
    sendButton.textContent = "Sending…";
    show(claimError, "");
    try {
      claim = await api.submit(claim.id);
      replacePill(slot, "submitted");
      sendButton.hidden = true;
      confirm.replaceChildren(tickIcon(22, "#1D7048", "#FFFFFF"), `Sent to your manager. Claim ${claim.id} is waiting for review.`);
      confirm.hidden = false;
      setResubmit(null);
      loadMine();
    } catch (error) {
      show(claimError, errorMessage(error));
      sendButton.disabled = false;
      sendButton.textContent = "Send to manager";
    }
  }

  function reset() {
    claim = null;
    slot.replaceChildren();
    actions.hidden = true;
    confirm.hidden = true;
    show(claimError, "");
    show(checkError, "");
    text.value = "";
    setResubmit(null);
    setEmpty(false);
    empty.hidden = false;
    text.focus();
  }

  form.addEventListener("submit", check);
  sendButton.addEventListener("click", send);
  document.getElementById("new-button").addEventListener("click", reset);
  document.getElementById("example-button").addEventListener("click", () => {
    text.value = EXAMPLE;
    invalid(text, false);
    show(checkError, "");
    text.focus();
  });
  name.addEventListener("input", () => {
    invalid(name, false);
    clearTimeout(nameTimer);
    nameTimer = setTimeout(() => {
      remember(name.value.trim());
      loadMine();
    }, 500);
  });
  document.getElementById("resubmit-cancel").addEventListener("click", () => {
    setResubmit(null);
    text.value = "";
    text.focus();
  });
  document.getElementById("mine-refresh").addEventListener("click", loadMine);
  name.value = remembered();
  loadMine();
  text.addEventListener("input", () => invalid(text, false));
}

/* Review page */

function initReviewPage() {
  const list = document.getElementById("queue-list");
  const count = document.getElementById("queue-count");
  const queueEmpty = document.getElementById("queue-empty");
  const queueError = document.getElementById("queue-error");
  const slot = document.getElementById("claim-slot");
  const decision = document.getElementById("decision");
  const comment = document.getElementById("comment");
  const help = document.getElementById("comment-help");
  const approveButton = document.getElementById("approve-button");
  const returnButton = document.getElementById("return-button");
  const decisionError = document.getElementById("decision-error");
  const allDone = document.getElementById("all-done");
  const toast = document.getElementById("toast");

  let queue = [];
  let selectedId = null;
  let current = null;
  let deciding = false;

  function chip(claim) {
    const info = issues(claim);
    return h("span", { className: `chip chip--${info.tone}`, text: info.short });
  }

  function renderQueue() {
    count.textContent = String(queue.length);
    queueEmpty.hidden = queue.length > 0;
    list.replaceChildren(...queue.map((claim) => {
      const item = h("button", {
        className: "queue-item",
        type: "button",
        "data-id": claim.id,
        "aria-current": claim.id === selectedId ? "true" : "false",
      },
        h("span", { className: "qi-row" },
          h("span", { className: "qi-name" }, claim.submitted_by || "Unnamed",
            claim.replaces_id ? h("span", { className: "qi-tag", text: "Resubmitted" }) : null),
          h("span", { className: "qi-total num", text: `${money(claim.total)} SAR` })),
        h("span", { className: "qi-row" },
          chip(claim),
          h("span", { className: "qi-when", text: relativeTime(claim.created_at) })));
      item.addEventListener("click", () => select(claim.id));
      return item;
    }));
  }

  function defaultHelp() {
    if (current && current.violation_count > 0) {
      return `Required. Say why you are returning it, or why you are approving despite ${plural(current.violation_count, "violation")}.`;
    }
    return "Required when returning a claim.";
  }

  function setHelp(message) {
    help.textContent = message || defaultHelp();
    help.classList.toggle("is-error", Boolean(message));
    if (message) comment.setAttribute("aria-invalid", "true");
    else comment.removeAttribute("aria-invalid");
  }

  async function select(id) {
    if (deciding) return;
    selectedId = id;
    renderQueue();
    setHelp("");
    show(decisionError, "");
    comment.value = "";
    if (id === null) {
      current = null;
      slot.replaceChildren();
      decision.hidden = true;
      allDone.hidden = queue.length > 0;
      return;
    }
    allDone.hidden = true;
    try {
      current = await api.claim(id);
      if (selectedId !== id) return;
      const summary = queue.find((c) => c.id === id);
      slot.replaceChildren(renderSheet(current, { when: summary ? relativeTime(summary.created_at) : "", fresh: true }));
      setHelp("");
      decision.hidden = false;
    } catch (error) {
      show(queueError, errorMessage(error));
    }
  }

  async function load(keepSelection) {
    show(queueError, "");
    try {
      queue = await api.queue();
    } catch (error) {
      show(queueError, errorMessage(error));
      return;
    }
    const stillThere = keepSelection && queue.some((c) => c.id === selectedId);
    await select(stillThere ? selectedId : queue.length ? queue[0].id : null);
  }

  async function decide(kind) {
    if (!current || deciding) return;
    const note = comment.value.trim();
    if (kind === "return" && !note) {
      setHelp(`Add a comment so ${current.submitted_by || "they"} knows what to fix.`);
      restartAnimation(comment, "shake");
      comment.focus();
      return;
    }
    if (kind === "approve" && current.violation_count > 0 && !note) {
      setHelp(`Add a reason for approving despite ${plural(current.violation_count, "violation")}. It is saved with the decision.`);
      restartAnimation(comment, "shake");
      comment.focus();
      return;
    }

    deciding = true;
    setHelp("");
    approveButton.disabled = true;
    returnButton.disabled = true;
    show(decisionError, "");
    const id = current.id;
    const who = current.submitted_by || "the submitter";

    try {
      await api.decide(id, kind, note);
    } catch (error) {
      deciding = false;
      approveButton.disabled = false;
      returnButton.disabled = false;
      show(decisionError, errorMessage(error));
      if (error instanceof ApiError && error.status === 409) await load(false);
      return;
    }

    const sheet = slot.querySelector(".sheet");
    replacePill(slot, kind === "approve" ? "approved" : "returned");
    if (sheet) {
      sheet.append(h("span", {
        className: `stamp stamp--${kind === "approve" ? "ok" : "breach"}`,
        "aria-hidden": "true",
        text: kind === "approve" ? "Approved" : "Returned",
      }));
    }
    await wait(900);
    const item = list.querySelector(`[data-id="${id}"]`);
    if (item) item.classList.add("is-leaving");
    await wait(400);

    toast.replaceChildren(tickIcon(18, "#FFFFFF", "#151821"),
      kind === "approve"
        ? `Claim ${id} approved${note && current.violation_count > 0 ? " with your reason" : ""}.`
        : `Claim ${id} returned to ${who}${who.endsWith(".") ? "" : "."}`);
    toast.hidden = false;
    restartAnimation(toast, "toast");

    deciding = false;
    approveButton.disabled = false;
    returnButton.disabled = false;
    await load(false);
  }

  approveButton.addEventListener("click", () => decide("approve"));
  returnButton.addEventListener("click", () => decide("return"));
  comment.addEventListener("input", () => setHelp(""));
  document.getElementById("refresh-button").addEventListener("click", () => load(true));
  load(false);
}

/* Policy page */

const RULE_GROUPS = [
  {
    title: "Spending limits",
    note: "An amount exactly at the limit is allowed. Anything above it is flagged.",
    types: ["max_per_person", "max_per_night", "max_per_day", "max_per_line"],
  },
  { title: "Receipts", note: "", types: ["receipt_required_above"] },
  { title: "Sent to your manager for review", note: "Flagged for a decision, not counted as a violation.", types: ["manual_review"] },
  { title: "Not reimbursed", note: "", types: ["not_allowed"] },
];

const LIMIT_UNITS = {
  max_per_person: "per person",
  max_per_night: "per night",
  max_per_day: "per day",
  max_per_line: "per item",
  receipt_required_above: "needs a receipt above",
};

function categoryName(category) {
  return category === "*" ? "Every line" : CATEGORY[category] || category;
}

function ruleRow(rule, currency) {
  const tone = rule.type === "manual_review" ? "review" : "violation";
  const hasLimit = typeof rule.limit === "number";
  return h("div", { className: "rule" },
    h("span", { className: `flag flag--${tone} rule-tag` }, h("span", { className: "tag", text: rule.id })),
    h("div", { className: "rule-body" },
      h("p", { className: "rule-text", text: rule.text || "" }),
      h("p", { className: "rule-scope", text: categoryName(rule.category) })),
    hasLimit
      ? h("div", { className: "rule-figure" },
        h("span", { className: "rule-unit", text: rule.type === "receipt_required_above" ? LIMIT_UNITS[rule.type] : "" }),
        h("span", { className: "rule-amount num" }, money(rule.limit), " ", h("small", { text: currency })),
        h("span", { className: "rule-unit", text: rule.type === "receipt_required_above" ? "" : LIMIT_UNITS[rule.type] || "" }))
      : h("div", { className: "rule-figure" }, h("span", { className: `rule-word rule-word--${tone}`, text: rule.type === "not_allowed" ? "Never" : "Review" })));
}

function initPolicyPage() {
  const groups = document.getElementById("rule-groups");
  const list = document.getElementById("category-list");
  const meta = document.getElementById("policy-meta");
  const title = document.getElementById("policy-title");
  const failure = document.getElementById("policy-error");

  api.policy().then((policy) => {
    const currency = policy.currency || "SAR";
    if (policy.title) title.textContent = policy.title;
    meta.replaceChildren(
      h("span", { className: "pill pill--review", text: `Version ${policy.version}` }),
      policy.effective ? h("span", { text: `In effect from ${shortDate(policy.effective)}` }) : null,
      h("span", { text: `Amounts in ${currency}` }),
      h("span", { text: plural(policy.rules.length, "rule") }));

    groups.replaceChildren(...RULE_GROUPS.map((group) => {
      const rows = policy.rules.filter((rule) => group.types.includes(rule.type));
      if (!rows.length) return null;
      return h("section", { className: "rule-group" },
        h("h3", { className: "rule-group-title", text: group.title }),
        group.note ? h("p", { className: "help", text: group.note }) : null,
        rows.map((rule) => ruleRow(rule, currency)));
    }).filter(Boolean));
    document.querySelector(".policy-sheet-wrap").append(tearEdge());

    const described = policy.categories || {};
    list.replaceChildren(...Object.keys(described).map((key) => {
      const matching = policy.rules.filter((rule) => rule.category === key || rule.category === "*");
      const blocking = matching.filter((rule) => rule.type === "not_allowed");
      const applies = blocking.length ? blocking : matching;
      return h("li", { className: "category" },
        h("p", { className: "category-name", text: described[key].label || key }),
        h("p", { className: "category-text", text: described[key].description || "" }),
        h("p", { className: "category-rules" }, applies.map((rule) =>
          h("span", { className: `flag flag--${rule.type === "manual_review" ? "review" : "violation"}` },
            h("span", { className: "tag", text: rule.id })))));
    }));
  }).catch((error) => show(failure, errorMessage(error)));
}

function loadCategoryLabels() {
  api.policy().then((policy) => {
    for (const [key, entry] of Object.entries(policy.categories || {})) {
      if (entry && entry.label) CATEGORY[key] = entry.label;
    }
  }).catch(() => { /* keep the built-in labels */ });
}

/* Start */

document.addEventListener("DOMContentLoaded", () => {
  const page = document.body.dataset.page;
  if (page !== "policy") loadCategoryLabels();
  if (page === "staff") initStaffPage();
  if (page === "review") initReviewPage();
  if (page === "policy") initPolicyPage();
});
