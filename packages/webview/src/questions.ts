import type { AgentQuestion, ApprovalAnswer, ApprovalRequest } from "@ditfa-ide/contract";

import { escapeHtml, whole } from "./markdown";

type QuestionsRequest = Extract<ApprovalRequest, { kind: "questions" }>;

/** What the user has picked so far on one card: an option (by index) or typed text, per question. */
interface Draft {
  index: number;
  picks: Record<string, { option: number | null; text: string }>;
}

/**
 * The agent's clarifying questions, as one card above the message box: a step per question, options with their
 * trade-off, the recommended one marked, and room to type something else. The questions come in the user's own
 * language; `dir="auto"` keeps right-to-left text right.
 */
export class QuestionCards {
  private readonly drafts = new Map<string, Draft>();
  private timer = 0;

  constructor(
    private readonly host: HTMLElement,
    private readonly answer: (answer: ApprovalAnswer) => void,
  ) {}

  render(requests: readonly ApprovalRequest[]): void {
    const cards = requests.filter((request): request is QuestionsRequest => request.kind === "questions");
    for (const id of this.drafts.keys()) if (!cards.some((card) => card.id === id)) this.drafts.delete(id);
    const focused = this.host.contains(document.activeElement) ? (document.activeElement as HTMLElement | null) : null;
    const focusKey = focused?.dataset.qText ?? null;
    this.host.innerHTML = cards.map((card) => this.card(card)).join("");
    this.host.hidden = cards.length === 0;
    this.tick(cards);
    if (focusKey) {
      const input = this.host.querySelector<HTMLInputElement>(`[data-q-text="${CSS.escape(focusKey)}"]`);
      input?.focus();
    }
  }

  /** True when the click was on a question card and has been handled. */
  handleClick(target: HTMLElement, requests: readonly ApprovalRequest[]): boolean {
    const node = target.closest<HTMLElement>("[data-q-card]");
    if (!node) return false;
    const request = requests.find((item): item is QuestionsRequest => item.kind === "questions" && item.id === node.dataset.qCard);
    if (!request) return true;
    const draft = this.draft(request);
    const question = request.questions[draft.index];

    const option = target.closest<HTMLElement>("[data-q-option]");
    const tab = target.closest<HTMLElement>("[data-q-tab]");
    if (option && question) {
      const picked = Number(option.dataset.qOption);
      const pick = this.pick(draft, question.id);
      pick.option = pick.option === picked ? null : picked;
      // A pick moves on to the next question; the last one waits for Send.
      if (pick.option !== null && draft.index < request.questions.length - 1) draft.index += 1;
      this.render(requests);
      this.focusPrimary();
    } else if (tab) {
      draft.index = Math.max(0, Math.min(request.questions.length - 1, Number(tab.dataset.qTab)));
      this.render(requests);
    } else if (target.closest("[data-q-back]")) {
      draft.index = Math.max(0, draft.index - 1);
      this.render(requests);
    } else if (target.closest("[data-q-next]")) {
      if (draft.index < request.questions.length - 1) {
        draft.index += 1;
        this.render(requests);
      } else {
        this.submit(request, draft);
      }
    } else if (target.closest("[data-q-skip]")) {
      this.answer({ id: request.id, kind: "questions", answers: {} });
      this.done(request.id);
    }
    return true;
  }

  /** Typing into "Something else" replaces the picked option for that question. */
  handleInput(target: HTMLInputElement, requests: readonly ApprovalRequest[]): boolean {
    const key = target.dataset.qText;
    if (!key) return false;
    const [cardId, questionId] = key.split("\u0000");
    const request = requests.find((item): item is QuestionsRequest => item.kind === "questions" && item.id === cardId);
    if (!request || !questionId) return true;
    const pick = this.pick(this.draft(request), questionId);
    pick.text = target.value;
    if (target.value.trim()) pick.option = null;
    // No re-render while typing: only the selection marks and the Send button follow.
    const card = target.closest<HTMLElement>("[data-q-card]");
    card?.querySelectorAll<HTMLElement>("[data-q-option]").forEach((row) => {
      row.classList.toggle("selected", Number(row.dataset.qOption) === pick.option);
      row.setAttribute("aria-checked", String(Number(row.dataset.qOption) === pick.option));
    });
    this.syncButtons(card, request);
    return true;
  }

  /** Keys inside a card: a digit picks that option, Enter goes on. */
  handleKey(event: KeyboardEvent): boolean {
    const target = event.target as HTMLElement;
    const node = target.closest<HTMLElement>("[data-q-card]");
    if (!node) return false;
    const typing = target.matches("input");
    // Enter in the text field goes on; on a button, the button itself answers.
    if (typing && event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      node.querySelector<HTMLButtonElement>("[data-q-next]:not([disabled])")?.click();
      return true;
    }
    if (!typing && /^[1-9]$/.test(event.key)) {
      const row = node.querySelector<HTMLElement>(`[data-q-option="${Number(event.key) - 1}"]`);
      if (row) {
        event.preventDefault();
        row.click();
      } else if (Number(event.key) - 1 === node.querySelectorAll("[data-q-option]").length) {
        event.preventDefault();
        node.querySelector<HTMLInputElement>("[data-q-text]")?.focus();
      }
      return true;
    }
    return false;
  }

  private card(request: QuestionsRequest): string {
    const draft = this.draft(request);
    const total = request.questions.length;
    const question = request.questions[Math.min(draft.index, total - 1)];
    if (!question) return "";
    const pick = this.pick(draft, question.id);
    const last = draft.index >= total - 1;
    const tabs =
      total > 1
        ? `<div class="q-tabs" role="tablist">${request.questions
            .map((item, index) => {
              const done = answered(draft.picks[item.id]);
              return `<button class="q-tab${index === draft.index ? " current" : ""}${done ? " done" : ""}" type="button" role="tab" aria-selected="${index === draft.index}" data-q-tab="${whole(index)}">
                <span class="q-tab-mark">${done ? "✓" : whole(index + 1)}</span><span dir="auto">${escapeHtml(item.header || `Question ${index + 1}`)}</span>
              </button>`;
            })
            .join("")}</div>`
        : "";
    const options = question.options
      .map((option, index) => {
        const selected = pick.option === index;
        return `<button class="q-option${selected ? " selected" : ""}" type="button" role="radio" aria-checked="${selected}" data-q-option="${whole(index)}">
          <span class="q-key">${whole(index + 1)}</span>
          <span class="q-option-text" dir="${rtl(option.label) ? "rtl" : "ltr"}">
            <span class="q-option-label"><span>${escapeHtml(option.label)}</span>${option.recommended ? `<span class="q-badge">Recommended</span>` : ""}</span>
            ${option.description ? `<small dir="auto">${escapeHtml(option.description)}</small>` : ""}
          </span>
          <span class="q-radio" aria-hidden="true"></span>
        </button>`;
      })
      .join("");
    const textKey = `${request.id}\u0000${question.id}`;
    const other = `<label class="q-other${pick.text.trim() ? " filled" : ""}">
        <span class="q-key">${whole(question.options.length + 1)}</span>
        <input class="q-input" type="${question.secret ? "password" : "text"}" dir="auto" autocomplete="off" spellcheck="false"
          placeholder="${question.options.length ? "Something else…" : "Type your answer…"}" aria-label="Your own answer" data-q-text="${escapeHtml(textKey)}" />
      </label>`;
    const ready = request.questions.every((item) => answered(draft.picks[item.id]));
    return `<section class="q-card" data-q-card="${escapeHtml(request.id)}" aria-label="Questions from Ditfa">
      <div class="q-head">
        <span class="q-icon" aria-hidden="true">?</span>
        <span class="q-title">${total > 1 ? `Ditfa has ${whole(total)} questions` : "Ditfa has a question"}</span>
        <span class="q-timer" data-q-deadline="${request.autoResolveAt ?? ""}"></span>
        ${total > 1 ? `<span class="q-step">${whole(draft.index + 1)} of ${whole(total)}</span>` : ""}
      </div>
      ${tabs}
      <div class="q-question" dir="auto">${escapeHtml(question.question)}</div>
      <div class="q-options" role="radiogroup">${options}${other}</div>
      <div class="q-actions">
        <button class="ghost-button" type="button" data-q-skip title="Ditfa goes on with its own judgement">Skip</button>
        <span class="spacer"></span>
        ${draft.index > 0 ? `<button class="ghost-button" type="button" data-q-back>Back</button>` : ""}
        <button class="primary small" type="button" data-q-next${last && !ready ? " disabled" : ""}>${last ? "Send answers" : "Next"}</button>
      </div>
    </section>`;
  }

  /** Writes typed answers back into the fields (never into markup) and keeps the countdown going. */
  private tick(cards: readonly QuestionsRequest[]): void {
    for (const card of cards) {
      const draft = this.draft(card);
      const question = card.questions[draft.index];
      if (!question) continue;
      const input = this.host.querySelector<HTMLInputElement>(`[data-q-text="${CSS.escape(`${card.id}\u0000${question.id}`)}"]`);
      if (input) input.value = this.pick(draft, question.id).text;
    }
    window.clearInterval(this.timer);
    const update = () => {
      let live = false;
      this.host.querySelectorAll<HTMLElement>("[data-q-deadline]").forEach((node) => {
        const at = Number(node.dataset.qDeadline);
        if (!at) return;
        const left = Math.max(0, Math.round((at - Date.now()) / 1000));
        live ||= left > 0;
        node.textContent = left > 0 ? `goes on in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}` : "";
      });
      if (!live) window.clearInterval(this.timer);
    };
    update();
    if (cards.some((card) => card.autoResolveAt)) this.timer = window.setInterval(update, 1000);
  }

  private syncButtons(card: HTMLElement | null, request: QuestionsRequest): void {
    const draft = this.draft(request);
    const next = card?.querySelector<HTMLButtonElement>("[data-q-next]");
    if (next && draft.index >= request.questions.length - 1) {
      next.disabled = !request.questions.every((item) => answered(draft.picks[item.id]));
    }
    card?.querySelector(".q-other")?.classList.toggle("filled", Boolean(card.querySelector<HTMLInputElement>("[data-q-text]")?.value.trim()));
  }

  private submit(request: QuestionsRequest, draft: Draft): void {
    const answers: Record<string, string[]> = {};
    for (const question of request.questions) {
      const text = answerText(question, draft.picks[question.id]);
      answers[question.id] = text ? [text] : [];
    }
    this.answer({ id: request.id, kind: "questions", answers });
    this.done(request.id);
  }

  private done(id: string): void {
    this.host.querySelector(`[data-q-card="${CSS.escape(id)}"]`)?.classList.add("answered");
  }

  private focusPrimary(): void {
    this.host.querySelector<HTMLButtonElement>("[data-q-next]:not([disabled])")?.focus();
  }

  private draft(request: QuestionsRequest): Draft {
    let draft = this.drafts.get(request.id);
    if (!draft) {
      draft = { index: 0, picks: {} };
      this.drafts.set(request.id, draft);
    }
    return draft;
  }

  private pick(draft: Draft, questionId: string): { option: number | null; text: string } {
    draft.picks[questionId] ??= { option: null, text: "" };
    return draft.picks[questionId];
  }
}

/** Whether text reads right to left (Persian, Arabic, Hebrew), judged by its first strong letter. */
function rtl(text: string): boolean {
  return /^[^A-Za-z\u00C0-\u024F]*[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/.test(text);
}

function answered(pick: { option: number | null; text: string } | undefined): boolean {
  return !!pick && (pick.option !== null || pick.text.trim().length > 0);
}

/** The label of the picked option, or the typed text. */
export function answerText(question: AgentQuestion, pick: { option: number | null; text: string } | undefined): string {
  if (!pick) return "";
  if (pick.text.trim()) return pick.text.trim();
  return pick.option === null ? "" : (question.options[pick.option]?.label ?? "");
}

