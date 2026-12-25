/** The OAuth consent screen: plain HTML without scripts, so its CSP can forbid them. */

const escape = (value: string) =>
  value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

const STYLE = `
:root{color-scheme:light dark;--bg:#f5f5f6;--card:#fff;--text:#18181b;--muted:#62626b;--line:#dcdce1;--accent:#2563eb}
@media(prefers-color-scheme:dark){:root{--bg:#111113;--card:#1b1b1f;--text:#f1f1f3;--muted:#a3a3ad;--line:#34343b;--accent:#3b75f0}}
*{box-sizing:border-box}body{margin:0;padding:24px 16px;background:var(--bg);color:var(--text);font:16px/1.5 system-ui,sans-serif}
main{max-width:460px;margin:4vh auto;padding:24px;background:var(--card);border:1px solid var(--line);border-radius:12px}
h1{font-size:22px;line-height:1.3;margin:0 0 8px}p{margin:0 0 16px}.muted{color:var(--muted);font-size:14px}
ul{padding-left:20px;margin:0 0 16px}fieldset{border:1px solid var(--line);border-radius:8px;margin:0 0 16px;padding:8px 14px}
legend{padding:0 6px;font-weight:600}label{display:flex;gap:10px;align-items:flex-start;padding:7px 0;overflow-wrap:anywhere}
input{margin:5px 0 0;flex:none}.list{padding-left:24px;max-height:260px;overflow:auto}
.row{display:flex;gap:10px;flex-wrap:wrap}button{flex:1;min-height:44px;padding:8px 16px;border-radius:8px;border:1px solid var(--line);background:transparent;color:inherit;font:inherit;cursor:pointer}
button.primary{background:var(--accent);border-color:var(--accent);color:#fff;font-weight:600}.error{color:#dc2626;font-weight:600}`;

const page = (title: string, body: string) =>
  `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
  `<title>${escape(title)} — OpenPost</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`;

export function errorPage(message: string): string {
  return page("Не удалось подключить", `<h1>Не удалось подключить</h1><p>${escape(message)}</p>`);
}

export function consentPage(input: {
  clientName: string;
  userName: string;
  projects: Array<{ id: string; name: string }>;
  request: string;
  /** The «act in my name» box, kept when the form comes back with an error. */
  actsForOwner?: boolean;
  error?: string;
}): string {
  const name = escape(input.clientName);
  const projects = input.projects
    .map((project) => `<label><input type="checkbox" name="projects" value="${escape(project.id)}"><span>${escape(project.name)}</span></label>`)
    .join("");
  return page(
    "Подключить ChatGPT",
    `<h1>Подключить ChatGPT к OpenPost?</h1>
<p class="muted">Подключение «${name}». Вы вошли как ${escape(input.userName)}.</p>
${input.error ? `<p class="error" role="alert">${escape(input.error)}</p>` : ""}
<p>ChatGPT сможет:</p>
<ul><li>читать проекты, публикации, задания и медиа;</li><li>создавать и менять посты, темы и контент-планы;</li><li>отправлять посты вам на проверку и назначать время.</li></ul>
<form method="post" action="/oauth/authorize">
<input type="hidden" name="request" value="${escape(input.request)}">
<fieldset><legend>Доступ</legend>
${projects ? `<label><input type="radio" name="scope" value="selected" checked><span>Только выбранные проекты</span></label><div class="list">${projects}</div>` : ""}
<label><input type="radio" name="scope" value="all"${projects ? "" : " checked"}><span>Все мои проекты, включая будущие, и создание новых</span></label>
</fieldset>
<fieldset><legend>Согласование</legend>
<label><input type="checkbox" name="actsForOwner" value="on"${input.actsForOwner ? " checked" : ""}><span>Действовать от моего имени: одобрять и отклонять посты, отвечать на вопросы агентов и входить в OpenPost в браузере как я</span></label>
<p class="muted">Без этой галочки пост одобряете только вы. С ней одобренное ChatGPT публикуется так же, как одобренное вами.</p>
</fieldset>
<div class="row"><button name="decision" value="deny">Отмена</button><button class="primary" name="decision" value="allow">Разрешить</button></div>
</form>
<p class="muted" style="margin:16px 0 0">Отключить доступ можно в разделе «Агенты».</p>`,
  );
}
