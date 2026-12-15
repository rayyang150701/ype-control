import { describe, expect, it } from 'vitest';
import {
  findDeletedNotionPageIds,
  isNotionPageActive,
  normalizeNotionPageId,
} from './notion-sync';

describe('notion-sync 刪除比對邏輯', () => {
  it('normalizeNotionPageId 會移除破折號並轉為小寫', () => {
    expect(normalizeNotionPageId('1234ABCD-5678-90EF-1234-567890ABCDEF')).toBe(
      '1234abcd567890ef1234567890abcdef'
    );
  });

  it('isNotionPageActive 會排除 archived 與 in_trash 頁面', () => {
    expect(isNotionPageActive({})).toBe(true);
    expect(isNotionPageActive({ archived: false, in_trash: false })).toBe(true);
    expect(isNotionPageActive({ archived: true })).toBe(false);
    expect(isNotionPageActive({ in_trash: true })).toBe(false);
  });

  it('應找出 Notion 已不存在或已刪除的 notion_page_id，並忽略手動行程（null）', () => {
    const existingTrips = [
      { notion_page_id: 'aaaa1111bbbb2222cccc3333dddd4444' }, // 仍存在
      { notion_page_id: 'eeee5555ffff6666aaaa7777bbbb8888' }, // Notion 已不存在
      { notion_page_id: 'cccc9999dddd0000eeee1111ffff2222' }, // Notion 已進垃圾桶
      { notion_page_id: null }, // 網頁端手動建立
    ];
    const notionPages = [
      { id: 'aaaa1111-bbbb-2222-cccc-3333dddd4444', archived: false, in_trash: false },
      { id: 'cccc9999-dddd-0000-eeee-1111ffff2222', in_trash: true },
    ];

    expect(findDeletedNotionPageIds(existingTrips, notionPages)).toEqual([
      'eeee5555ffff6666aaaa7777bbbb8888',
      'cccc9999dddd0000eeee1111ffff2222',
    ]);
  });

  it('空清單防呆：Notion 回傳 0 筆有效頁面時，不刪除任何行程', () => {
    const existingTrips = [
      { notion_page_id: 'aaaa1111bbbb2222cccc3333dddd4444' },
      { notion_page_id: 'eeee5555ffff6666aaaa7777bbbb8888' },
    ];

    expect(findDeletedNotionPageIds(existingTrips, [])).toEqual([]);
    expect(
      findDeletedNotionPageIds(existingTrips, [
        { id: 'aaaa1111-bbbb-2222-cccc-3333dddd4444', archived: true },
      ])
    ).toEqual([]);
  });

  it('保留資料庫原本儲存的 notion_page_id 格式且不重複', () => {
    const existingTrips = [
      { notion_page_id: '1111-2222' },
      { notion_page_id: '1111-2222' },
      { notion_page_id: '3333-4444' },
    ];
    const notionPages = [{ id: '33334444' }];

    expect(findDeletedNotionPageIds(existingTrips, notionPages)).toEqual(['1111-2222']);
  });
});
