// 上傳／更新合約產生器的範本到 Supabase Storage（私有 bucket）。
// 範本含客戶資料與公司條款，不放進 repo；請放在本機資料夾後執行：
//   node scripts/upload-contract-templates.mjs <範本資料夾>
// 資料夾內需有 contract_template_v2.docx、acceptance_hardware_template.docx、acceptance_function_template.docx（可只放要更新的）。
import { createClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
dotenv.config({ path: './.env' });

const BUCKET = 'contract-drafts';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const dir = process.argv[2];
if (!dir) {
  console.error('用法：node scripts/upload-contract-templates.mjs <範本資料夾>');
  process.exit(1);
}

const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

const { data: bucket } = await supabase.storage.getBucket(BUCKET);
if (!bucket) {
  const { error } = await supabase.storage.createBucket(BUCKET, {
    public: false,
    fileSizeLimit: 30 * 1024 * 1024,
    allowedMimeTypes: ['application/pdf', DOCX],
  });
  if (error) throw error;
  console.log('已建立私有 bucket', BUCKET);
}

let n = 0;
for (const name of ['contract_template_v2.docx', 'acceptance_hardware_template.docx', 'acceptance_function_template.docx']) {
  const file = join(dir, name);
  if (!existsSync(file)) continue;
  const { error } = await supabase.storage.from(BUCKET).upload(`templates/${name}`, readFileSync(file), { contentType: DOCX, upsert: true });
  if (error) throw error;
  console.log('已上傳', name);
  n++;
}
if (!n) console.error('資料夾內找不到範本檔');
