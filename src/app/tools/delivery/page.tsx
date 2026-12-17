import { ToolsShell } from '@/components/tools/tools-shell';
import { DeliverySlipTool } from '@/components/tools/delivery-slip-tool';

export const dynamic = 'force-dynamic';

export default function DeliverySlipPage() {
  return (
    <ToolsShell active="delivery">
      <DeliverySlipTool />
    </ToolsShell>
  );
}
