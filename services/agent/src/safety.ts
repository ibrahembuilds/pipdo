import type { Command } from './commands.ts';
import type { PointInfo, WindowInfo } from './helper.ts';

/**
 * The safety gate. Every command passes through it just before it runs, with what is really
 * under the pointer or in focus at that moment (from Windows UI Automation, not from the model).
 *
 * deny:    never run (typing into password fields, destructive shell commands, odd addresses).
 * confirm: runs only if you press Allow on the bar at the top of the screen.
 */
export type Verdict = { kind: 'allow' } | { kind: 'confirm'; reason: string } | { kind: 'deny'; reason: string };

export interface GateContext {
  /** What is under the pointer target (clicks, drags). */
  target?: PointInfo | null;
  /** What is under the point a drag ends on. */
  drop?: PointInfo | null;
  /** The element that has keyboard focus (typing, keys). */
  focused?: PointInfo | null;
  /** The window in front. */
  window?: WindowInfo | null;
}

const ALLOW: Verdict = { kind: 'allow' };

/** Buttons and links whose click has effects outside this computer, or deletes things. */
export const RISKY_NAME = new RegExp(
  String.raw`\b(send|send now|submit|post|publish|tweet|reply all|pay|pay now|purchase|buy|buy now|order|place order|checkout|check out|` +
    String.raw`transfer|donate|subscribe|delete|delete all|remove|discard|don'?t save|empty (recycle )?bin|uninstall|format|factory reset|` +
    String.raw`sign out|log ?out|deactivate|close account|share|merge|deploy|confirm purchase|confirm payment|approve|authori[sz]e)\b`,
  'i',
);

/** The same words on buttons in other languages. Whole words only, so "Absender" is not "senden". */
const RISKY_WORDS = [
  // Spanish, Portuguese
  'enviar|eliminar|borrar|excluir|apagar|pagar|comprar|publicar|transferir|descartar|compartir|compartilhar|desinstalar|cerrar sesión|terminar sessão|realizar pedido|no guardar|não salvar|não guardar',
  // French, Italian
  'envoyer|supprimer|effacer|payer|acheter|publier|transférer|partager|désinstaller|(?:se )?déconnecter|déconnexion|ne pas enregistrer|invia|elimina|cancella|paga|acquista|pubblica|trasferisci|condividi|disinstalla|disconnetti|non salvare',
  // German, Dutch
  'senden|absenden|löschen|bezahlen|kaufen|bestellen|veröffentlichen|überweisen|entfernen|verwerfen|teilen|deinstallieren|abmelden|nicht speichern|verzenden|versturen|verwijderen|betalen|kopen|publiceren|afmelden|uitloggen|niet opslaan',
  // Polish, Turkish
  'wyślij|usuń|zapłać|kup|opublikuj|wyloguj|odinstaluj|nie zapisuj|gönder|sil|öde|satın al|yayınla|paylaş|çıkış yap|kaydetme',
  // Indonesian, Malay, Vietnamese
  'kirim|hantar|hapus|padam|bayar|beli|terbitkan|bagikan|kongsi|log keluar|jangan simpan|gửi|xóa|xoá|thanh toán|mua|đăng xuất|không lưu',
  // Russian, Ukrainian, Arabic
  'отправить|удалить|оплатить|купить|опубликовать|перевести|поделиться|выйти|не сохранять|надіслати|видалити|сплатити|купити|опублікувати|вийти|إرسال|أرسل|حذف|ادفع|دفع|شراء|نشر|مشاركة|تحويل|تسجيل الخروج|عدم الحفظ',
].join('|');
const RISKY_NAME_WORLD = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${RISKY_WORDS})(?![\p{L}\p{N}])`, 'iu');
/** Chinese, Japanese, Korean and Thai do not put spaces between words. */
const RISKY_NAME_NO_SPACES = /发送|發送|傳送|删除|刪除|支付|付款|购买|購買|提交|发布|發佈|转账|轉帳|退出登录|登出|不保存|不儲存|卸载|送信|削除|支払|購入|投稿|振込|ログアウト|保存しない|アンインストール|보내기|전송|삭제|결제|구매|게시|송금|로그아웃|저장 안 함|ส่ง|ลบ|ชำระเงิน|ซื้อ|โอนเงิน|ออกจากระบบ|ไม่บันทึก/;

export function isRisky(name: string): boolean {
  return RISKY_NAME.test(name) || RISKY_NAME_WORLD.test(name) || RISKY_NAME_NO_SPACES.test(name);
}

/** The button that says yes to whatever the window's title asks. */
const YES_NAME = /^(yes|yes to all|ok|continue|confirm|proceed|allow|accept|sí|si|sim|oui|ja|tak|evet|ya|да|так|نعم|موافق|是|确定|確定|はい|예|확인|ใช่|ตกลง)$/i;

/** Fields that take secrets or money details. */
const SENSITIVE_FIELD = /\b(pass(word|code|phrase)?|pin|otp|one[- ]time|verification code|security code|2fa|mfa|cvv|cvc|card number|credit card|iban|routing|account number|ssn|social security|seed phrase|recovery phrase|private key|api key|secret)\b/i;

/** Commands that wipe disks, delete trees or run downloaded code, when typed into a shell. */
const DANGEROUS_TEXT = new RegExp(
  [
    String.raw`\brm\s+-[a-z]*[rf][a-z]*\b`,
    String.raw`\b(del|erase)\s+(\/[a-z]\s+)*.*(\/s|\/q)`,
    String.raw`\b(rd|rmdir)\s+\/s\b`,
    String.raw`\bformat(\.com)?\s+[a-z]:`,
    String.raw`\bremove-item\b.*-recurse`,
    String.raw`\b(diskpart|bcdedit|vssadmin\s+delete|cipher\s+\/w|clear-disk|format-volume|initialize-disk)\b`,
    String.raw`\bshutdown(\.exe)?\s+\/[srp]\b`,
    String.raw`\breg(\.exe)?\s+(delete|import|restore)\b`,
    String.raw`\b(iex|invoke-expression)\b`,
    String.raw`\b(powershell|pwsh)(\.exe)?\b.*\s-e(nc(odedcommand)?)?\s`,
    String.raw`\b(curl|wget|iwr|invoke-webrequest)\b.*\|\s*(sh|bash|iex|powershell|pwsh)\b`,
    String.raw`\bsudo\b`,
    String.raw`\bmkfs\b`,
  ].join('|'),
  'i',
);

/** A card number or similar long digit run is never typed by the agent. */
const CARD_NUMBER = /\b(?:\d[ -]?){13,19}\b/;

const TERMINALS = /^(cmd|powershell|pwsh|windowsterminal|wt|conhost|openconsole|bash|wsl|mintty|alacritty|wezterm-gui|ubuntu\d*)$/i;

/** Apps where Enter sends what you wrote. */
const CHAT_APPS = /^(slack|teams|ms-teams|msteams|whatsapp([.]root)?|telegram|discord(ptb|canary)?|signal|messenger|wechat|weixin|line|skype|viber|element|mattermost|rocket[.]chat|zalo|kakaotalk|beeper)$/i;
const BROWSERS = /^(chrome|msedge|firefox|brave|opera|vivaldi|arc|zen)$/i;
/** The same apps in a browser tab, which shows its page title first: "(3) WhatsApp - Google Chrome". */
const CHAT_PAGES = /\b(whatsapp|messenger|slack|discord|telegram|microsoft teams|google chat|wechat|skype)\b/i;
const SEARCH_FIELD = /\b(search|find|filter|address|url|jump to|go to|buscar|pesquisar|rechercher|suchen|suche|cerca|zoeken|szukaj|ara|cari)\b|поиск|بحث|搜索|検索|검색|ค้นหา/iu;
/** Windows titles its Run box in your language. */
const RUN_BOX = /^(run|ejecutar|executar|exécuter|ausführen|esegui|uitvoeren|uruchamianie|çalıştır|jalankan|выполнить|تشغيل|运行|執行|ファイル名を指定して実行|실행)$/i;

function sendsOnEnter(ctx: GateContext): boolean {
  const w = ctx.window;
  if (!w || (!CHAT_APPS.test(w.process) && !(BROWSERS.test(w.process) && CHAT_PAGES.test(w.title)))) return false;
  if (SEARCH_FIELD.test(label(ctx.focused))) return false;
  return !/^(listitem|treeitem|tabitem|button|menuitem|hyperlink|checkbox|radiobutton)$/.test(ctx.focused?.role ?? '');
}

/** Enter or Space on a button is a click on it. */
function pressed(ctx: GateContext): Verdict {
  if (!/button|hyperlink|link|menuitem|splitbutton/.test(ctx.focused?.role ?? '')) return ALLOW;
  const name = label(ctx.focused);
  if (name && isRisky(name)) return { kind: 'confirm', reason: `Press “${name.slice(0, 60)}”?` };
  return saysYes(name, ctx.window) ?? ALLOW;
}

function saysYes(name: string, w: WindowInfo | null | undefined): Verdict | null {
  // Only small windows of their own: a browser puts any page's title there.
  if (!w || BROWSERS.test(w.process) || !YES_NAME.test(name) || !isRisky(w.title)) return null;
  return { kind: 'confirm', reason: `“${name}” to “${w.title.slice(0, 60)}”?` };
}

function label(p: PointInfo | null | undefined): string {
  if (!p) return '';
  return (p.name || p.context || '').trim();
}

export function isTerminal(w: WindowInfo | null | undefined): boolean {
  return !!w && (TERMINALS.test(w.process) || (/^explorer$/i.test(w.process) && RUN_BOX.test(w.title.trim())));
}

function has(keys: string[], ...want: string[]): boolean {
  return want.every((k) => keys.includes(k));
}

export function checkCommand(cmd: Command, ctx: GateContext = {}): Verdict {
  switch (cmd.verb) {
    case 'click':
    case 'double':
    case 'right': {
      const name = label(ctx.target);
      if (cmd.verb === 'right') return ALLOW;
      if (name && isRisky(name)) return { kind: 'confirm', reason: `Click “${name.slice(0, 60)}”?` };
      if (ctx.target?.unknown) return { kind: 'confirm', reason: 'Click here? I can’t tell what is there.' };
      return saysYes(name, ctx.window) ?? ALLOW;
    }
    case 'drag': {
      const name = label(ctx.drop);
      if (/recycle bin|\btrash\b|papelera|lixeira|corbeille|papierkorb|cestino|prullenbak|kosz|geri dönüşüm|корзина|سلة المحذوفات|回收站|ごみ箱|휴지통|ถังรีไซเคิล/iu.test(name) || isRisky(name)) return { kind: 'confirm', reason: `Drag onto “${name.slice(0, 60)}”?` };
      return ALLOW;
    }
    case 'type': {
      if (ctx.focused?.password) return { kind: 'deny', reason: 'I never type into password fields. Type it yourself, then ask me to continue.' };
      if (DANGEROUS_TEXT.test(cmd.text)) return { kind: 'deny', reason: 'That text is a command that can delete files or run downloaded code, so I will not type it.' };
      if (CARD_NUMBER.test(cmd.text.replace(/[^\d -]/g, ' '))) return { kind: 'deny', reason: 'That looks like a card or account number. Type it yourself.' };
      const field = label(ctx.focused);
      if (field && SENSITIVE_FIELD.test(field)) return { kind: 'confirm', reason: `Type into “${field.slice(0, 50)}”?` };
      if (/\n/.test(cmd.text) && isTerminal(ctx.window)) return { kind: 'confirm', reason: 'Run this in the terminal?' };
      // Only a line break on its own is pressed as Enter; longer text is pasted, which never sends.
      if (/^\n+$/.test(cmd.text)) return checkCommand({ verb: 'key', keys: ['enter'] }, ctx);
      return ALLOW;
    }
    case 'key': {
      const k = cmd.keys;
      if (has(k, 'shift', 'delete')) return { kind: 'confirm', reason: 'Shift+Delete deletes permanently. Go ahead?' };
      if (has(k, 'ctrl', 'enter') || has(k, 'alt', 's')) return { kind: 'confirm', reason: 'This shortcut usually sends a message. Send it?' };
      if (k.length === 1 && k[0] === 'enter') {
        if (isTerminal(ctx.window)) return { kind: 'confirm', reason: 'Run this command?' };
        if (sendsOnEnter(ctx)) return { kind: 'confirm', reason: 'Enter sends the message here. Send it?' };
        return pressed(ctx);
      }
      if (k.length === 1 && k[0] === 'space') return pressed(ctx);
      if (k.length === 1 && k[0] === 'delete' && /explorer/i.test(ctx.window?.process ?? '')) {
        return { kind: 'confirm', reason: 'Delete the selected files?' };
      }
      return ALLOW;
    }
    case 'open': {
      const t = cmd.target.trim();
      if (/^[a-z][a-z0-9+.-]*:/i.test(t) && !/^(https?:\/\/|mailto:)/i.test(t)) return { kind: 'deny', reason: 'I only open web addresses (https://…) and apps.' };
      if (!/^(https?:\/\/|mailto:)/i.test(t) && !/^[\w .&+()'-]{1,80}$/.test(t)) return { kind: 'deny', reason: 'That is not an app name or a web address.' };
      return ALLOW;
    }
    default:
      return ALLOW;
  }
}
