import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ScheduleLabClient } from '@/components/schedule-lab/schedule-lab-client';
import { projectOf, type CaseIndexItem } from '@/components/schedule-lab/lab-model';

// 案例清單在 build 時讀好（只有名稱與任務數）；內容在瀏覽器選了才載入。不連資料庫。
export const dynamic = 'force-static';

function loadIndex(): CaseIndexItem[] {
  const dir = join(process.cwd(), 'src', 'lib', 'schedule-engine', '__fixtures__');
  return readdirSync(dir)
    .filter((f) => /^case-\d+\.json$/.test(f))
    .sort()
    .map((file) => {
      const c = JSON.parse(readFileSync(join(dir, file), 'utf8')) as { name: string; tasks: unknown[] };
      return {
        file,
        num: file.replace(/^case-(\d+)\.json$/, '$1'),
        name: c.name,
        project: projectOf(c.name),
        tasks: c.tasks.length,
      };
    });
}

export default function ScheduleLabPage() {
  return <ScheduleLabClient cases={loadIndex()} />;
}
