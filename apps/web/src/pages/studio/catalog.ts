import { starters } from "./design.js";
import { defaults, templates, type Draft } from "./templates.js";

function sidebar(title:string,slug:string,description:string,object:string,fields:string):Draft {
  return {title,slug,manifest:{...defaults("widget"),objects:[object],description,reads:[object+".get"]},
    html:'<section class="t-stack">\n  <div data-terr-mode="record" data-terr-object="'+object+'"\n    data-terr-fields="'+fields+'"></div>\n</section>'};
}
const followUp:Draft={
  title:"Create a follow-up",slug:"create-a-follow-up",
  manifest:{...defaults("action"),description:"Review a new task linked to the open deal.",objects:["deal"],writes:["task.create"]},
  html:`<section class="t-stack">
  <label class="t-field">Follow-up
    <input id="subject" class="t-input" type="text" maxlength="500">
  </label>
  <label class="t-field">Due date
    <input id="day" class="t-input" type="date">
  </label>
  <button type="button" class="t-btn t-btn--primary" id="create">Review task</button>
  <p role="status" id="message" class="t-muted"></p>
</section>
<script>
  const ctx = await terr.context();
  const subject = document.getElementById("subject");
  const day = document.getElementById("day");
  const button = document.getElementById("create");
  const status = document.getElementById("message");
  button.addEventListener("click", async () => {
    if (!subject.value.trim() || !day.value) { status.textContent = "Enter a follow-up and due date."; return; }
    button.disabled = true;
    try {
      const result = await terr.run("task.create", {
        subject: subject.value.trim(), due_date: day.value,
        links: [{object_type: ctx.object, record_id: ctx.recordId}]
      }, {summary: "Create a follow-up for this deal"});
      subject.value = "";
      day.value = "";
      status.textContent = result.status === "executed" ? "Task created." : "Submitted for approval.";
    } catch (e) { status.textContent = e.message; }
    finally { button.disabled = false; }
  });
</script>`,
};
const { blank, ...pages }=starters;
export const catalog: Record<string,Draft>={
  ...pages, page:templates.page,
  salesDesk:templates.app,
  widget:templates.widget,
  contact:sidebar("Contact card","contact-card","Keep a contact’s job title, phone and email close at hand.","contact","first_name,last_name,title,phone,email"),
  deal:sidebar("Deal snapshot","deal-snapshot","Show the amount, next step and expected close in the deal sidebar.","deal","name,amount,currency,close_date,next_step"),
  action:templates.action, followUp,
};

// Reusing a template never replaces an existing item. The server still enforces slug uniqueness.
export function uniqueDraft(start:Draft, used:readonly string[]) {
  if (!start.slug || !used.includes(start.slug)) return start;
  const taken=new Set(used);
  for(let n=2; ;n++){
    const suffix="-"+n;
    const slug=start.slug.slice(0,80-suffix.length).replace(/-+$/,"")+suffix;
    if(!taken.has(slug))return {...start,slug};
  }
}
export function templateDraft(key:string|null,used:readonly string[]) {
  if (key==="blank") return blank;
  return key&&Object.hasOwn(catalog,key)?uniqueDraft(catalog[key]!,used):undefined;
}
