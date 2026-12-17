import { ToolsShell } from '@/components/tools/tools-shell';
import { CompletionSlipTool } from '@/components/tools/completion-slip-tool';

export const dynamic = 'force-dynamic';

export default function CompletionSlipPage() {
  return (
    <ToolsShell active="completion">
      <CompletionSlipTool />
    </ToolsShell>
  );
}
