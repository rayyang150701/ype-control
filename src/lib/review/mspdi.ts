/**
 * MS Project XML（MSPDI，「另存新檔 → XML 格式」）→ 匯入檔 ScheduleImportFile。
 *
 * 讓 PM 不必安裝任何東西：在 MS Project（或免費的 ProjectLibre）把排程另存成 XML，
 * 直接在「匯入排程」選取即可。轉換在瀏覽器端完成，結果仍交給 parseScheduleImport 檢查。
 *
 * 純字串處理（不依賴 DOMParser），伺服器、瀏覽器與測試都能用。
 *
 * 對應規則
 * - UID → id；OutlineLevel 0（專案摘要列）與 IsNull=1 的空白列略過。
 * - parentId 依大綱順序與 OutlineLevel 推算。
 * - 工期：ISO 8601（PT40H0M0S）÷ 每日工時（專案的 MinutesPerDay，預設 480 分鐘）＝工作日。
 * - 相依 Type：0=FF、1=FS、2=SF、3=SS；LinkLag 單位是 1/10 分鐘，換算為工作日。
 *   百分比格式的延遲（LagFormat 19/20）無法換算成天數，以 0 計並列入 warnings。
 * - 負責人：取該任務第一個指派資源的名稱。
 */
import type { ScheduleImportFile, ScheduleImportLink, ScheduleImportTask, ScheduleLinkType } from './types';

export interface MspdiConvertResult {
  ok: boolean;
  file?: ScheduleImportFile;
  errors: string[];
  warnings: string[];
}

const LINK_TYPES: Record<string, ScheduleLinkType> = { '0': 'FF', '1': 'FS', '2': 'SF', '3': 'SS' };

/** 會包含同名子元素（Start、Finish…）的巢狀區塊，讀直接欄位前先移除 */
const NESTED_BLOCKS = ['Baseline', 'ExtendedAttribute', 'PredecessorLink', 'TimephasedData', 'OutlineCode'];

function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&');
}

/** 取出所有 <tag>…</tag> 區塊的內容（不處理同名巢狀，MSPDI 沒有這種情況） */
function blocks(xml: string, tag: string): string[] {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'g');
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) out.push(m[1]);
  return out;
}

function firstBlock(xml: string, tag: string): string | null {
  const b = blocks(xml, tag);
  return b.length ? b[0] : null;
}

/** 讀一個簡單欄位 <tag>值</tag>；自我關閉 <tag/> 視為空 */
function field(xml: string, tag: string): string | null {
  const m = xml.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([^<]*)</${tag}>`));
  return m ? decodeEntities(m[1].trim()) : null;
}

function stripNested(xml: string): string {
  let s = xml;
  for (const tag of NESTED_BLOCKS) {
    s = s.replace(new RegExp(`<${tag}(?:\\s[^>]*)?>[\\s\\S]*?</${tag}>`, 'g'), '');
  }
  return s;
}

const dateOf = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);

/** ISO 8601 工期（PT40H0M0S、P2DT4H…）→ 分鐘 */
function durationMinutes(v: string | null): number {
  if (!v) return 0;
  const m = v.match(/^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/);
  if (!m) return 0;
  const [, d, h, min, sec] = m;
  return (Number(d || 0) * 24 + Number(h || 0)) * 60 + Number(min || 0) + Number(sec || 0) / 60;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function isMspdiXml(text: string): boolean {
  const head = text.slice(0, 2000);
  return /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<Project[\s>]/.test(head) || /schemas\.microsoft\.com\/project/.test(head);
}

export function mspdiToImportFile(xml: string): MspdiConvertResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!isMspdiXml(xml)) {
    return { ok: false, errors: ['不是 MS Project XML 檔（請在 MS Project 選「另存新檔 → XML 格式」）'], warnings };
  }

  // 專案層級設定（在 <Tasks> 之前的部分）
  const tasksStart = xml.indexOf('<Tasks');
  const header = tasksStart >= 0 ? xml.slice(0, tasksStart) : xml;
  const minutesPerDay = Number(field(header, 'MinutesPerDay')) || 480;
  const projectName = field(header, 'Title') || field(header, 'Name') || undefined;

  // 資源與指派 → 每個任務的負責人
  const resourceName = new Map<string, string>();
  for (const r of blocks(firstBlock(xml, 'Resources') ?? '', 'Resource')) {
    const uid = field(r, 'UID');
    const name = field(r, 'Name');
    if (uid && name) resourceName.set(uid, name);
  }
  const ownerOf = new Map<string, string>();
  for (const a of blocks(firstBlock(xml, 'Assignments') ?? '', 'Assignment')) {
    const taskUid = field(a, 'TaskUID');
    const resUid = field(a, 'ResourceUID');
    const name = resUid ? resourceName.get(resUid) : undefined;
    if (taskUid && name && !ownerOf.has(taskUid)) ownerOf.set(taskUid, name);
  }

  const tasksXml = firstBlock(xml, 'Tasks');
  if (!tasksXml) return { ok: false, errors: ['檔案裡找不到任務（<Tasks>）'], warnings };

  const tasks: ScheduleImportTask[] = [];
  const links: ScheduleImportLink[] = [];
  const parentStack: { level: number; id: string }[] = [];
  let lagPercentCount = 0;

  for (const raw of blocks(tasksXml, 'Task')) {
    const flat = stripNested(raw);
    const uid = field(flat, 'UID');
    if (!uid) continue;
    if (field(flat, 'IsNull') === '1') continue;
    const level = Number(field(flat, 'OutlineLevel') ?? '1');
    if (level <= 0) continue; // 專案摘要列

    const name = field(flat, 'Name') ?? '';
    if (!name) {
      warnings.push(`任務 UID ${uid} 沒有名稱，已略過`);
      continue;
    }

    while (parentStack.length && parentStack[parentStack.length - 1].level >= level) parentStack.pop();
    const parentId = parentStack.length ? parentStack[parentStack.length - 1].id : null;
    parentStack.push({ level, id: uid });

    const percent = Math.max(0, Math.min(100, Number(field(flat, 'PercentComplete') ?? '0') || 0));
    tasks.push({
      id: uid,
      parentId,
      wbs: field(flat, 'WBS') ?? field(flat, 'OutlineNumber') ?? '',
      name,
      outlineLevel: level,
      isSummary: field(flat, 'Summary') === '1',
      durationDays: round2(durationMinutes(field(flat, 'Duration')) / minutesPerDay),
      start: dateOf(field(flat, 'Start')),
      finish: dateOf(field(flat, 'Finish')),
      actualStart: dateOf(field(flat, 'ActualStart')),
      actualFinish: dateOf(field(flat, 'ActualFinish')),
      percent,
      owner: ownerOf.get(uid) ?? null,
    });

    for (const pl of blocks(raw, 'PredecessorLink')) {
      const predId = field(pl, 'PredecessorUID');
      if (!predId) continue;
      const type = LINK_TYPES[field(pl, 'Type') ?? '1'] ?? 'FS';
      const lagFormat = field(pl, 'LagFormat');
      let lagDays = 0;
      if (lagFormat === '19' || lagFormat === '20') {
        lagPercentCount++;
      } else {
        lagDays = round2((Number(field(pl, 'LinkLag') ?? '0') || 0) / 10 / minutesPerDay);
      }
      links.push({ predId, succId: uid, type, lagDays });
    }
  }

  // 只保留兩端都存在的相依（指向專案摘要列或被略過的列會被移除）
  const ids = new Set(tasks.map((t) => t.id));
  const validLinks = links.filter((l) => ids.has(l.predId) && ids.has(l.succId));
  if (validLinks.length < links.length) {
    warnings.push(`${links.length - validLinks.length} 條相依指向不存在的任務，已略過`);
  }
  if (lagPercentCount > 0) {
    warnings.push(`${lagPercentCount} 條相依的延遲是百分比格式，無法換算天數，以 0 天計`);
  }

  if (tasks.length === 0) errors.push('檔案裡沒有可匯入的任務');
  if (errors.length) return { ok: false, errors, warnings };

  return {
    ok: true,
    errors,
    warnings,
    file: {
      format: 'ype-schedule',
      version: 1,
      projectName,
      exportedAt: new Date().toISOString(),
      tasks,
      links: validLinks,
    },
  };
}
