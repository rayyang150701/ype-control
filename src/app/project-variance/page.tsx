import { redirect } from 'next/navigation';

/**
 * 「專案-Gap Analysis」已移除（2026-11-30，由「專案檢討會」取代）。
 * 舊網址、書籤一律轉到專案檢討會。資料（projects.on_hold_notes 的 wbsItems／phaseSchedules、待辦的 WBS 標記）保留未動。
 */
export default function ProjectVarianceRedirect() {
  redirect('/project-review');
}
