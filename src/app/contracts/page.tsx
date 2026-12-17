import { ContractGenerator } from '@/components/contracts/contract-generator';
import { ToolsShell } from '@/components/tools/tools-shell';

export const dynamic = 'force-dynamic';

export default function ContractsPage() {
  return (
    <ToolsShell active="contracts">
      <ContractGenerator embedded />
    </ToolsShell>
  );
}
