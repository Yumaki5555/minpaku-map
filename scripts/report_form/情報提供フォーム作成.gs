// 「民泊・旅館業マップ」情報の提供・間違いの報告 の Google フォームと管理表を作る（Google Apps Script）
// 元にしたもの：「声を届ける。」の 報告フォーム作成.gs（同じしくみ・同じ使い方）
//
// 使い方（script.google.com の新しいプロジェクトに、この全文を貼り付けて）：
//   1. 上の関数の選択で「setup」を選んで「実行」（初回だけ Google の許可画面が出ます）
//   2. 実行ログに、フォームの回答用 URL・編集用 URL・管理表の URL・事前入力の番号が出ます
//   何度実行しても、フォームと管理表は1つだけです（2回目以降は設定を整え直すだけ）。
//   テストの回答（「詳しい内容」が【テスト】で始まるもの）は deleteTestResponses で消せます。
//
// パスワードや認証の情報はここに書きません。作った物の ID だけをスクリプトのプロパティに保存します。
// 受け付けた情報の扱い方は、民泊マップ\情報提供の扱い.md に書いてあります。

function setup() {
  const props = PropertiesService.getScriptProperties();
  let form = openOrNull_(() => FormApp.openById(props.getProperty('FORM_ID')));
  if (!form) {
    form = FormApp.create(FORM_TITLE);
    props.setProperty('FORM_ID', form.getId());
  }
  configureForm_(form);
  const items = buildItems_(form);

  let ss = openOrNull_(() => SpreadsheetApp.openById(props.getProperty('SHEET_ID')));
  if (!ss) {
    ss = SpreadsheetApp.create(SHEET_TITLE);
    props.setProperty('SHEET_ID', ss.getId());
    ss.getSheets()[0].setName(MANAGE_SHEET);
  }
  let dest = '';
  try { dest = form.getDestinationId(); } catch (e) {}
  if (dest !== ss.getId()) form.setDestination(FormApp.DestinationType.SPREADSHEET, ss.getId());
  SpreadsheetApp.flush();

  setupSheets_(ss.getId());
  installTrigger_(form);
  syncManageSheet();
  report_(form, ss, items);
}

const FORM_TITLE = '民泊・旅館業マップ｜情報の提供・間違いの報告';
const SHEET_TITLE = '民泊・旅館業マップ｜情報提供の管理';
const MANAGE_SHEET = '管理';
// 管理シートの列：A〜E と H はフォームの回答から自動で写す。F（対応状況）と G（対応メモ）だけを手で書く
const MANAGE_HEAD = ['受付日時', 'お知らせの種類', '対象の施設', '詳しい内容', '施設との関係', '対応状況', '対応メモ', '回答ID（消さない）'];
const COL_STATUS = 6, COL_MEMO = 7, COL_ID = 8;
const STATUSES = ['未確認', '確認中', 'メモを添えた', '修正済み', '対応しない'];
const STATUS_COLORS = { '未確認': '#fff4cc', '確認中': '#dbeafe', 'メモを添えた': '#dcfce7', '修正済み': '#dcfce7', '対応しない': '#eeeeee' };
const TEST_MARK = '【テスト】';

const DESCRIPTION = [
  '地図に載っている施設について、実際と違うところや間違いをお知らせください。匿名で送れます。',
  '',
  '・この地図は、自治体が公表している一覧をそのまま載せています。お寄せいただいた情報で、一覧の内容を書き換えることはしません。確認のうえ、地図に「寄せられた情報（運営者メモ）」として添えることがあります。',
  '・運営者から自治体へ連絡することはしません。自治体の一覧を直してほしいとき（営業していない施設が載っているなど）は、ご自身で自治体の担当窓口へご連絡ください。窓口は「声を届ける。」（https://yumaki5555.github.io/todokeru/）で探せます。',
  '・すべてのお知らせへの対応・返信はお約束できません。',
  '・地図に載っていない民泊（届け出のない民泊など）は、このフォームでは受け付けていません。自治体の担当窓口へ直接ご連絡ください。',
  '',
  '※ 住んでいる方のお名前など、個人情報は書かないでください。',
  '※ サイト：https://yumaki5555.github.io/minpaku-map/',
].join('\n');
const CONFIRMATION = 'お知らせありがとうございました。いただいた内容を確認し、地図へのメモの追加や修正に役立てます。運営者から自治体へ連絡することはしませんので、自治体の一覧を直してほしいときは、ご自身で自治体の担当窓口へご連絡ください（窓口は「声を届ける。」https://yumaki5555.github.io/todokeru/ で探せます）。';

// 質問（順番どおり）。type：choice＝選択式、para＝長文、text＝1行
const QUESTIONS = {
  kind: {
    type: 'choice', required: true, title: 'お知らせの種類',
    choices: [
      '民泊・旅館として営業していない（住宅になっているなど）', '地図の位置がずれている', '施設名・住所・番号などの間違い',
      'サイトの不具合・使いにくいところ', 'その他',
    ],
  },
  facility: {
    type: 'text', required: false, title: '対象の施設（届出番号・住所）',
    help: '地図の吹き出しの「この施設について知らせる」から開いた場合は、自動で入ります。',
  },
  detail: {
    type: 'para', required: true, title: '詳しい内容を教えてください',
    help: '何が、どう違っているかを書いてください。わかる範囲で、いつごろからかも書いてください。住んでいる方のお名前など、個人情報は書かないでください。',
  },
  relation: {
    type: 'choice', required: false, title: 'この施設とあなたの関係',
    help: '対応を考えるときの参考にします。答えなくてもかまいません。',
    choices: ['住んでいる・持ち主・管理している', '近くに住んでいる・近くで働いている', 'その他・答えない'],
  },
  source: {
    type: 'para', required: false, title: '根拠になる情報（公式ページのURLなど）',
    help: '自治体の公式ページなど、確かめられる情報があれば書いてください。確認が早くなります。',
  },
  contact: {
    type: 'text', required: false, title: 'お名前・連絡先',
    help: '返信が必要な場合だけご記入ください（例：お名前とメールアドレス）。空欄のまま匿名で送れます。サイトには載せません。',
  },
};

function configureForm_(form) {
  form.setTitle(FORM_TITLE);
  form.setDescription(DESCRIPTION);
  form.setConfirmationMessage(CONFIRMATION);
  try { form.setEmailCollectionType(FormApp.EmailCollectionType.DO_NOT_COLLECT); } catch (e) { form.setCollectEmail(false); }
  form.setLimitOneResponsePerUser(false); // true にすると Google へのログインが必要になる
  form.setAllowResponseEdits(false);
  form.setPublishingSummary(false); // 回答の概要を回答者に見せない
  form.setProgressBar(false);
  form.setAcceptingResponses(true);
  try { form.setRequireLogin(false); } catch (e) {} // 個人のアカウントでは設定がない（ログイン不要）
  try { if (form.isPublished && !form.isPublished()) form.setPublished(true); } catch (e) {}
}

function buildItems_(form) {
  const out = {};
  const existing = form.getItems();
  Object.keys(QUESTIONS).forEach((key, i) => {
    const q = QUESTIONS[key];
    let item = existing.find((it) => it.getTitle() === q.title);
    let typed;
    if (q.type === 'choice') {
      typed = item ? item.asMultipleChoiceItem() : form.addMultipleChoiceItem();
      typed.setChoiceValues(q.choices);
    } else if (q.type === 'para') {
      typed = item ? item.asParagraphTextItem() : form.addParagraphTextItem();
    } else {
      typed = item ? item.asTextItem() : form.addTextItem();
    }
    typed.setTitle(q.title).setHelpText(q.help || '').setRequired(q.required);
    if (typed.getIndex() !== i) form.moveItem(typed.getIndex(), i);
    out[key] = form.getItemById(typed.getId());
  });
  return out;
}

function setupSheets_(ssId) {
  let ss = SpreadsheetApp.openById(ssId);
  let resp = findResponseSheet_(ss);
  for (let i = 0; !resp && i < 10; i++) {
    Utilities.sleep(1500);
    ss = SpreadsheetApp.openById(ssId);
    resp = findResponseSheet_(ss);
  }
  if (!resp) throw new Error('フォームの回答のシートが見つかりません');
  // 回答の原本は変えない：編集しようとすると警告が出るようにする
  if (resp.getProtections(SpreadsheetApp.ProtectionType.SHEET).length === 0) {
    resp.protect().setDescription('フォームの回答の原本です。編集・並べ替え・行の削除をしないでください。').setWarningOnly(true);
  }

  const m = ss.getSheetByName(MANAGE_SHEET) || ss.insertSheet(MANAGE_SHEET);
  const n = MANAGE_HEAD.length;
  const rows = m.getMaxRows() - 1;
  m.getRange(1, 1, 1, n).setValues([MANAGE_HEAD]).setFontWeight('bold').setBackground('#e8eef0');
  m.getRange(1, COL_STATUS).setNote('ここ（対応状況）と「対応メモ」だけを編集してください。空欄は「未確認」と同じです。');
  m.getRange('A1').setNote('受付日時〜施設との関係は、フォームの回答から自動で写します（原本は「フォームの回答」のシート）。名前・連絡先は原本にだけあります。');
  m.setFrozenRows(1);
  [150, 180, 240, 420, 160, 120, 260, 120].forEach((w, i) => m.setColumnWidth(i + 1, w));
  const body = m.getRange(2, 1, rows, n);
  body.setVerticalAlignment('top');
  m.getRange(2, 2, rows, 4).setWrap(true);
  m.getRange(2, COL_MEMO, rows, 1).setWrap(true);
  m.getRange(2, 1, rows, 1).setNumberFormat('yyyy/mm/dd hh:mm');
  const rule = SpreadsheetApp.newDataValidation().requireValueInList(STATUSES, true).setAllowInvalid(false).build();
  m.getRange(2, COL_STATUS, rows, 1).setDataValidation(rule);
  m.setConditionalFormatRules(STATUSES.map((s) =>
    SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied('=$F2="' + s + '"').setBackground(STATUS_COLORS[s]).setRanges([body]).build()));
  m.hideColumns(COL_ID);
  // 写しの列（A〜E と回答ID）も、編集しようとすると警告
  m.getProtections(SpreadsheetApp.ProtectionType.RANGE).forEach((p) => p.remove());
  m.getRange('A:E').protect().setDescription('フォームの回答の写し（自動）').setWarningOnly(true);
  m.getRange('H:H').protect().setDescription('回答ID（自動・消さない）').setWarningOnly(true);
  ss.setActiveSheet(m);
  ss.moveActiveSheet(1);
}

function findResponseSheet_(ss) {
  return ss.getSheets().find((s) => { try { return !!s.getFormUrl(); } catch (e) { return false; } }) || null;
}

function installTrigger_(form) {
  const has = ScriptApp.getProjectTriggers().some((t) => t.getHandlerFunction() === 'onReportSubmit' && t.getTriggerSourceId() === form.getId());
  if (!has) ScriptApp.newTrigger('onReportSubmit').forForm(form).onFormSubmit().create();
}

// 回答が届くたびに動く：管理シートにまだない回答を写す
function onReportSubmit(e) {
  syncManageSheet();
}

// フォームの回答のうち、管理シートにまだないものを末尾に足す（何度実行しても重ならない）
function syncManageSheet() {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const props = PropertiesService.getScriptProperties();
    const form = FormApp.openById(props.getProperty('FORM_ID'));
    const m = SpreadsheetApp.openById(props.getProperty('SHEET_ID')).getSheetByName(MANAGE_SHEET);
    const last = m.getLastRow();
    const known = new Set(last > 1 ? m.getRange(2, COL_ID, last - 1, 1).getValues().map((r) => String(r[0])) : []);
    const rows = form.getResponses().filter((r) => !known.has(r.getId())).map((r) => {
      const a = answers_(r);
      const detail = [a[QUESTIONS.detail.title], a[QUESTIONS.source.title] ? '根拠：' + a[QUESTIONS.source.title] : ''].filter(Boolean).join('\n');
      return [r.getTimestamp(), safe_(a[QUESTIONS.kind.title]), safe_(a[QUESTIONS.facility.title]), safe_(detail),
        safe_(a[QUESTIONS.relation.title]), '未確認', '', r.getId()];
    });
    if (!rows.length) return;
    const need = last + rows.length - m.getMaxRows();
    if (need > 0) m.insertRowsAfter(m.getMaxRows(), need);
    m.getRange(last + 1, 1, rows.length, rows[0].length).setValues(rows);
  } finally {
    lock.releaseLock();
  }
}

// テストの回答（「詳しい内容」が【テスト】で始まるもの）だけを、フォーム・回答シート・管理シートから消す
function deleteTestResponses() {
  const props = PropertiesService.getScriptProperties();
  const form = FormApp.openById(props.getProperty('FORM_ID'));
  const ss = SpreadsheetApp.openById(props.getProperty('SHEET_ID'));
  const tests = form.getResponses().filter((r) => (answers_(r)[QUESTIONS.detail.title] || '').indexOf(TEST_MARK) === 0);
  const ids = new Set(tests.map((r) => r.getId()));

  const resp = findResponseSheet_(ss);
  const values = resp.getDataRange().getValues();
  const col = values[0].indexOf(QUESTIONS.detail.title);
  let sheetRows = 0;
  for (let i = values.length - 1; i >= 1 && col >= 0; i--) {
    if (String(values[i][col]).indexOf(TEST_MARK) === 0) { resp.deleteRow(i + 1); sheetRows++; }
  }
  const m = ss.getSheetByName(MANAGE_SHEET);
  let manageRows = 0;
  const last = m.getLastRow();
  const g = last > 1 ? m.getRange(2, COL_ID, last - 1, 1).getValues() : [];
  for (let i = g.length - 1; i >= 0; i--) {
    if (ids.has(String(g[i][0]))) { m.deleteRow(i + 2); manageRows++; }
  }
  tests.forEach((r) => form.deleteResponse(r.getId()));
  Logger.log(JSON.stringify({ 消したフォームの回答: tests.length, 回答シートの行: sheetRows, 管理シートの行: manageRows, 残りの回答: form.getResponses().length }));
}

// 設定の確認だけ（何も変えない）
function checkSettings() {
  const props = PropertiesService.getScriptProperties();
  const form = FormApp.openById(props.getProperty('FORM_ID'));
  const ss = SpreadsheetApp.openById(props.getProperty('SHEET_ID'));
  const items = {};
  Object.keys(QUESTIONS).forEach((k) => { items[k] = form.getItems().find((it) => it.getTitle() === QUESTIONS[k].title); });
  report_(form, ss, items);
}

function report_(form, ss, items) {
  // 事前入力の番号（entry.〇〇）を、事前入力 URL から読み取る（サイトは「対象の施設」を事前に書き込んで開く）
  const pre = form.createResponse()
    .withItemResponse(items.kind.asMultipleChoiceItem().createResponse('その他'))
    .withItemResponse(items.facility.asTextItem().createResponse('FACILITY'))
    .withItemResponse(items.detail.asParagraphTextItem().createResponse('DETAIL'))
    .toPrefilledUrl();
  const names = { 'その他': 'kind', 'FACILITY': 'facility', 'DETAIL': 'detail' };
  const entries = {};
  const re = /(entry\.\d+)=([^&]*)/g;
  let mt;
  while ((mt = re.exec(pre))) entries[names[decodeURIComponent(mt[2].replace(/\+/g, ' '))]] = mt[1];

  const tryGet = (f) => { try { return f(); } catch (e) { return '（取得できず：' + e.message + '）'; } };
  const info = {
    回答用URL: form.getPublishedUrl(),
    短縮URL: tryGet(() => form.shortenFormUrl(form.getPublishedUrl())),
    編集用URL: form.getEditUrl(),
    管理表URL: ss.getUrl(),
    事前入力の番号: entries,
    設定: {
      公開: tryGet(() => form.isPublished()),
      回答を受付: form.isAcceptingResponses(),
      ログイン必須: tryGet(() => form.requiresLogin()),
      メール収集: tryGet(() => form.collectsEmail()),
      回答は1回まで: form.hasLimitOneResponsePerUser(),
      概要を公開: form.isPublishingSummary(),
      回答の編集: form.canEditResponse(),
      確認メッセージ: form.getConfirmationMessage(),
      質問: form.getItems().map((it) => {
        const t = it.getType();
        const req = t === FormApp.ItemType.MULTIPLE_CHOICE ? it.asMultipleChoiceItem().isRequired()
          : t === FormApp.ItemType.PARAGRAPH_TEXT ? it.asParagraphTextItem().isRequired()
          : t === FormApp.ItemType.TEXT ? it.asTextItem().isRequired() : null;
        return it.getTitle() + '｜' + t + (req ? '｜必須' : '｜任意');
      }),
      回答数: form.getResponses().length,
      フォームの編集者: form.getEditors().map((u) => u.getEmail()),
      管理表の編集者: ss.getEditors().map((u) => u.getEmail()),
      管理表の閲覧者: ss.getViewers().map((u) => u.getEmail()),
    },
  };
  Logger.log('RESULT_JSON ' + JSON.stringify(info));
}

function answers_(r) {
  const o = {};
  r.getItemResponses().forEach((ir) => { o[ir.getItem().getTitle()] = String(ir.getResponse()); });
  return o;
}

// 「=」などで始まる文字が式として動かないようにする
function safe_(s) {
  s = s == null ? '' : String(s);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function openOrNull_(f) {
  try { return f(); } catch (e) { return null; }
}
