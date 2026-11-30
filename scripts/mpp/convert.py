"""
.mpp → 排程引擎測試案例（去識別化）轉換腳本

用法（一定要加 -I，避免從目前資料夾載入其他 .py）：
  python -I scripts/mpp/convert.py --src "<.mpp 資料夾>" \
      --out src/lib/schedule-engine/__fixtures__ \
      --private-out "<repo 外的資料夾>"

需求：Java 11+（例如 Temurin 21 JRE）、pip install mpxj jpype1

輸出：
  --out          每個「內容不同」的 .mpp 一份 JSON，名稱已去識別化（任務 01、人員 A、專案 X），只保留日期與結構。
  --private-out  對照表（真實檔名 ↔ 案例編號、真實人名 ↔ 代號）與含真實名稱的原始資料，
                 只能放在 repo 外；若指到 repo 內，腳本會拒絕執行。

測試案例格式：
  {
    "name": "專案 A-v1",
    "projectStart": "YYYY-MM-DD",
    "calendar": {"workWeek": [1..7 ISO 星期], "exceptions": [{"from","to","working"}]},
    "tasks":    [輸入欄位…],
    "links":    [{"pred","succ","type","lag"}],
    "expected": [{"id","start","finish","critical","percent","totalFloat"}],
    "expectedProject": {"start","finish"}
  }
"""
import argparse
import hashlib
import json
import os
import re
import subprocess
import sys

import jpype
import mpxj  # noqa: F401  (載入 MPXJ jar 到 classpath)


def repo_root():
    here = os.path.dirname(os.path.abspath(__file__))
    try:
        out = subprocess.check_output(['git', '-C', here, 'rev-parse', '--show-toplevel'], text=True).strip()
        return os.path.normcase(os.path.abspath(out))
    except Exception:
        return os.path.normcase(os.path.abspath(os.path.join(here, '..', '..')))


def s(x):
    return '' if x is None else str(x)


def date_of(x):
    """Java LocalDateTime → 'YYYY-MM-DD'"""
    return None if x is None else str(x)[:10]


def time_of(x):
    return None if x is None else str(x)[11:16]


def dt_field(x, default_time):
    """日期欄位：時間是慣例值（開始類 08:00、完成類 17:00）時只寫日期，否則寫 'YYYY-MM-DDTHH:MM'"""
    if x is None:
        return None
    t = time_of(x)
    if t == default_time:
        return date_of(x)
    if t not in ('08:00', '17:00'):
        raise ValueError(f'不支援的時間 {t}（只支援 08:00／17:00）')
    return f'{date_of(x)}T{t}'


CONSTRAINT_TIME = {'SNET': '08:00', 'SNLT': '08:00', 'MSO': '08:00', 'FNET': '17:00', 'FNLT': '17:00', 'MFO': '17:00'}


def days(duration):
    """MPXJ Duration → 工作日（本批檔案全部以天為單位；其他單位依 8 小時/天換算）"""
    if duration is None:
        return 0
    v = float(duration.getDuration())
    u = s(duration.getUnits())
    if u in ('d', 'ed'):
        return v
    if u in ('h', 'eh'):
        return v / 8
    if u in ('m', 'em'):
        return v / 480
    if u in ('w', 'ew'):
        return v * 5
    if u in ('mo', 'emo'):
        return v * 20
    raise ValueError('未知的工期單位 ' + u)


def as_int_days(v):
    r = round(v)
    if abs(v - r) > 1e-9:
        raise ValueError(f'非整數工作日 {v}（目前引擎以「天」為最小單位）')
    return int(r)


CONSTRAINT = {
    'AS_SOON_AS_POSSIBLE': 'ASAP',
    'AS_LATE_AS_POSSIBLE': 'ALAP',
    'START_NO_EARLIER_THAN': 'SNET',
    'START_NO_LATER_THAN': 'SNLT',
    'FINISH_NO_EARLIER_THAN': 'FNET',
    'FINISH_NO_LATER_THAN': 'FNLT',
    'MUST_START_ON': 'MSO',
    'MUST_FINISH_ON': 'MFO',
}


class Labeler:
    """把真實名稱換成代號：同一個真實值 → 同一個代號"""

    def __init__(self, prefix, letters=True):
        self.prefix = prefix
        self.letters = letters
        self.map = {}

    def get(self, real):
        if real not in self.map:
            n = len(self.map)
            self.map[real] = f'{self.prefix} {self._code(n)}'
        return self.map[real]

    def _code(self, n):
        if not self.letters:
            return f'{n + 1:02d}'
        out = ''
        n += 1
        while n > 0:
            n, r = divmod(n - 1, 26)
            out = chr(65 + r) + out
        return out


def read_project(path, owners):
    from org.mpxj.reader import UniversalProjectReader
    from java.time import DayOfWeek

    p = UniversalProjectReader().read(path)
    props = p.getProjectProperties()
    cal = p.getDefaultCalendar()

    week = []
    for i, name in enumerate(['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY']):
        if s(cal.getCalendarDayType(getattr(DayOfWeek, name))) == 'WORKING':
            week.append(i + 1)
    exceptions = []
    for e in cal.getCalendarExceptions():
        exceptions.append({'from': date_of(e.getFromDate()), 'to': date_of(e.getToDate()), 'working': bool(e.getWorking())})
    exceptions.sort(key=lambda e: e['from'])

    minutes_per_day = props.getMinutesPerDay()
    if minutes_per_day is not None and int(str(minutes_per_day)) != 480:
        raise ValueError('每日工時不是 8 小時')

    all_tasks = [t for t in p.getTasks() if t.getID() is not None]
    project_task = next((t for t in all_tasks if (t.getOutlineLevel() or 0) == 0), None)
    # 真正的空白列（MS Project 的 null task）略過；沒有名稱但有工期的列仍是任務，要保留
    rows = [t for t in all_tasks if (t.getOutlineLevel() or 0) > 0 and not t.getNull()]
    uid2id = {int(str(t.getUniqueID())): int(str(t.getID())) for t in rows}

    tasks, expected, links, raw = [], [], [], []
    for t in rows:
        tid = int(str(t.getID()))
        parent = t.getParentTask()
        parent_id = None
        if parent is not None and (parent.getOutlineLevel() or 0) > 0:
            parent_id = uid2id.get(int(str(parent.getUniqueID())))
        children = [c for c in t.getChildTasks() if not c.getNull()]
        is_summary = bool(t.getSummary()) and len(children) > 0
        manual = s(t.getTaskMode()) == 'MANUALLY_SCHEDULED'
        ctype = CONSTRAINT.get(s(t.getConstraintType()), s(t.getConstraintType()))
        owner_names = sorted({s(a.getResource().getName()) for a in t.getResourceAssignments() if a.getResource() is not None and a.getResource().getName()})
        task = {
            'id': tid,
            'name': None,  # 稍後填代號
            'outlineLevel': int(str(t.getOutlineLevel())),
            'parentId': parent_id,
            'summary': is_summary,
            'mode': 'manual' if manual else 'auto',
            'duration': as_int_days(days(t.getDuration())),
            'milestone': bool(t.getMilestone()),
            'constraintType': ctype,
            'constraintDate': dt_field(t.getConstraintDate(), CONSTRAINT_TIME.get(ctype)) if ctype not in ('ASAP', 'ALAP') else None,
            'actualStart': None if is_summary else dt_field(t.getActualStart(), '08:00'),
            'actualFinish': None if is_summary else dt_field(t.getActualFinish(), '17:00'),
            'percentComplete': None if is_summary else round(float(str(t.getPercentageComplete() or 0))),
            # 進行中任務的實際工期（工作日，可有小數）；MS Project 的摘要完成% 用它彙總，不是用四捨五入後的完成%
            'actualDuration': None,
            'owner': ', '.join(owners.get(n) for n in owner_names) or None,
        }
        if is_summary:
            # 摘要任務本身被指派了資源（不是子任務的指派）：MS Project 會讓它的完成% 停在 99 直到該指派做完
            own = [a for a in t.getResourceAssignments() if a.getResource() is not None]
            pending = [a for a in own if a.getRemainingWork() is not None and a.getRemainingWork().getDuration() > 0]
            if pending:
                task['summaryWorkPending'] = True
        act = days(t.getActualDuration()) if t.getActualDuration() is not None else 0
        if not is_summary and 0 < act < task['duration']:
            task['actualDuration'] = round(act, 6)
        else:
            del task['actualDuration']
        if manual:
            task['manualStart'] = dt_field(t.getStart(), '08:00')
            task['manualFinish'] = dt_field(t.getFinish(), '17:00')
        tasks.append(task)
        slack = t.getTotalSlack()
        expected.append({
            'id': tid,
            'start': date_of(t.getStart()),
            'finish': date_of(t.getFinish()),
            'critical': bool(t.getCritical()),
            'percent': round(float(str(t.getPercentageComplete() or 0))),
            'totalFloat': None if slack is None else days(slack),
        })
        for r in t.getPredecessors():
            pred_uid = int(str(r.getPredecessorTask().getUniqueID()))
            if pred_uid not in uid2id:
                continue
            lag = r.getLag()
            links.append({
                'pred': uid2id[pred_uid],
                'succ': tid,
                'type': s(r.getType()),
                'lag': as_int_days(days(lag)) if lag is not None else 0,
            })
        raw.append({
            'id': tid, 'name': s(t.getName()), 'owners': owner_names,
            'start': s(t.getStart()), 'finish': s(t.getFinish()),
            'constraintDate': s(t.getConstraintDate()), 'actualStart': s(t.getActualStart()), 'actualFinish': s(t.getActualFinish()),
            'text1': s(t.getText(1)), 'text2': s(t.getText(2)),
        })

    case = {
        'projectStart': date_of(props.getStartDate()),
        'calendar': {'workWeek': week, 'exceptions': exceptions},
        'tasks': tasks,
        'links': links,
        'expected': expected,
        'expectedProject': {
            'start': date_of(project_task.getStart()) if project_task else None,
            'finish': date_of(project_task.getFinish()) if project_task else None,
        },
    }
    return case, raw, s(props.getProjectTitle())


def dump_case(case):
    """精簡格式：最上層每個欄位一行、陣列每個元素一行，方便看 diff"""
    def one(v):
        return json.dumps(v, ensure_ascii=False, separators=(',', ':'))
    lines = ['{']
    keys = list(case.keys())
    for i, k in enumerate(keys):
        v = case[k]
        end = ',' if i < len(keys) - 1 else ''
        if isinstance(v, list):
            lines.append(f' {one(k)}:[')
            for j, item in enumerate(v):
                lines.append('  ' + one(item) + (',' if j < len(v) - 1 else ''))
            lines.append(' ]' + end)
        elif isinstance(v, dict) and k == 'calendar':
            lines.append(f' {one(k)}:{{"workWeek":{one(v["workWeek"])},"exceptions":[')
            ex = v['exceptions']
            for j, item in enumerate(ex):
                lines.append('  ' + one(item) + (',' if j < len(ex) - 1 else ''))
            lines.append(' ]}' + end)
        else:
            lines.append(f' {one(k)}:{one(v)}{end}')
    lines.append('}')
    return '\n'.join(lines) + '\n'


def project_key(filename):
    """依檔名推出「同一個專案」：去掉日期、版本尾碼，用來把同專案不同版本歸到同一個代號"""
    base = os.path.splitext(filename)[0]
    base = re.sub(r'[-_ ]?(\d{8}|\d{4})(-\d+)?(更正)?$', '', base)
    base = re.sub(r'-ver\d+$', '', base)
    base = re.sub(r'[-_ ]?\d{8}$', '', base)
    return base.strip('-_ ')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--src', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--private-out', required=True)
    args = ap.parse_args()

    root = repo_root()
    priv = os.path.normcase(os.path.abspath(args.private_out))
    if priv == root or priv.startswith(root + os.sep):
        sys.exit('--private-out 不可放在 repo 裡（含真實名稱）')

    jpype.startJVM()
    files = []
    for d, _, fs in os.walk(args.src):
        for f in fs:
            if f.lower().endswith('.mpp') and not f.startswith('~$'):
                files.append(os.path.join(d, f))
    files.sort()

    owners = Labeler('人員')
    projects = Labeler('專案')
    seen = {}
    mapping = []
    version_count = {}
    os.makedirs(args.out, exist_ok=True)
    os.makedirs(args.private_out, exist_ok=True)
    raw_all = {}

    for path in files:
        rel = os.path.relpath(path, args.src)
        try:
            case, raw, _title = read_project(path, owners)
        except Exception as e:  # noqa: BLE001
            mapping.append({'file': rel, 'skipped': str(e)})
            print('略過（無法轉換）:', e)
            continue
        digest = hashlib.sha256(json.dumps(case, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:12]
        if digest in seen:
            mapping.append({'file': rel, 'duplicateOf': seen[digest]})
            continue
        proj = projects.get(project_key(os.path.basename(path)))
        version_count[proj] = version_count.get(proj, 0) + 1
        case_name = f'{proj}-v{version_count[proj]}'
        # 任務名稱依列號給代號
        for t in case['tasks']:
            t['name'] = f"任務 {t['id']:02d}"
        case = {'name': case_name, **case}
        fname = f"case-{len(seen) + 1:02d}.json"
        seen[digest] = fname
        with open(os.path.join(args.out, fname), 'w', encoding='utf-8', newline='\n') as fh:
            fh.write(dump_case(case))
        mapping.append({'file': rel, 'case': fname, 'name': case_name})
        raw_all[fname] = {'file': rel, 'tasks': raw}
        print('轉換', fname, case_name, len(case['tasks']), '任務')

    with open(os.path.join(args.private_out, 'mapping.json'), 'w', encoding='utf-8') as fh:
        json.dump({'files': mapping, 'owners': owners.map, 'projects': projects.map}, fh, ensure_ascii=False, indent=1)
    with open(os.path.join(args.private_out, 'raw.json'), 'w', encoding='utf-8') as fh:
        json.dump(raw_all, fh, ensure_ascii=False, indent=1)
    print(f'完成：{len(seen)} 份不重複案例（共 {len(files)} 個 .mpp）')


if __name__ == '__main__':
    main()
