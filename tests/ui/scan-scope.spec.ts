import { test, expect } from '@playwright/test';

async function mixedFolder(page: import('@playwright/test').Page, photos: number, videos = false) {
  await page.addInitScript(
    ({ photos, videos }) => {
      const items = Array.from({ length: photos }, (_, i) => ({
        id: `scope-${i}`,
        folderId: 1,
        name: `sample-${i}.jpg`,
        relative: `sample-${i}.jpg`,
        width: 320,
        height: 240,
        bytes: 1000,
        modified: 0,
        captured: null,
        rating: null,
        revision: 0,
        format: 'jpg',
      }));
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          transformCallback: () => 1,
          unregisterCallback: () => {},
          convertFileSrc: () =>
            `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"><rect width="320" height="240" fill="#617b68"/></svg>')}`,
          invoke: async (cmd: string, args: Record<string, any> = {}) => {
            if (cmd === 'register_style_exit_guard') return;
            if (cmd === 'load_workspace') return null;
            if (cmd === 'choose_folder')
              return { id: 1, name: 'Generated mixed folder', demo: false };
            if (cmd === 'cancel_scan' || cmd === 'save_workspace') return;
            if (cmd === 'video_card') return { seconds: 83, poster: null };
            if (cmd === 'close_video_player') return;
            if (cmd === 'export_history') return [];
            if (cmd === 'set_rating')
              return {
                token: 'v1',
                changes: args.ids.map((id: string) => ({
                  id,
                  before: null,
                  after: args.rating,
                  revision: 1,
                })),
              };
            if (cmd === 'play_videos') {
              sessionStorage.setItem('playing', JSON.stringify(args.ids));
              (window as any).movieEvent = args.onEvent.onmessage;
              return;
            }
            if (cmd === 'player_rated') {
              sessionStorage.setItem('playerSaved', JSON.stringify([args.id, args.rating]));
              return;
            }
            if (cmd === 'scan_folder') {
              if (videos)
                args.onEvent.onmessage({
                  kind: 'videos',
                  items: [
                    {
                      ...items[0],
                      id: 'video-1',
                      name: 'trip.mov',
                      relative: 'Clips/trip.mov',
                      format: 'mov',
                      uncertainPair: true,
                    },
                  ],
                });
              if (items.length) args.onEvent.onmessage({ kind: 'batch', items });
              args.onEvent.onmessage({
                kind: 'done',
                count: items.length,
                warnings: [],
                skipped: { videos: 3, raw: 1, images: 2 },
              });
              return;
            }
            throw Error(`Unhandled ${cmd}`);
          },
        },
      });
    },
    { photos, videos },
  );
  await page.goto('/');
  await page
    .locator('.welcome')
    .getByRole('button', { name: '打开照片文件夹', exact: true })
    .click();
}

test('mixed folders explain skipped media with whole-folder counts despite filtering', async ({
  page,
}) => {
  await mixedFolder(page, 2);
  await page.getByText('已跳过 6 个文件', { exact: true }).click();
  const scope = page.getByRole('note', { name: '扫描范围' });
  await expect(scope).toContainText('已载入 2 张照片');
  await expect(scope).toContainText('视频 3 个');
  await expect(scope).toContainText('RAW 1 个');
  await expect(scope).toContainText('不支持的图片 2 张');
  await page.getByRole('textbox', { name: '搜索照片' }).fill('no match');
  await expect(page.getByRole('heading', { name: '所有照片 0 / 2', exact: true })).toBeVisible();
  await expect(scope).toContainText('已载入 2 张照片');
});

test('a folder without supported photos explains media were skipped rather than lost', async ({
  page,
}) => {
  await mixedFolder(page, 0);
  await page.getByText('已跳过 6 个文件', { exact: true }).click();
  await expect(page.getByRole('note', { name: '扫描范围' })).toContainText('已载入 0 张照片');
  await expect(page.getByRole('note', { name: '扫描范围' })).toContainText('跳过的文件保留原位');
  await expect(page.getByRole('button', { name: '重新扫描当前文件夹', exact: true })).toBeVisible();
});

test('compact toolbar fits a narrow gallery while searching and exposes scan details', async ({
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 640 });
  await mixedFolder(page, 2);
  await page.getByLabel('搜索照片', { exact: true }).fill('nothing');
  const header = page.locator('.topbar');
  const reset = page.getByRole('button', { name: '清除筛选', exact: true });
  // React updates the count and reset button as the focused search field expands.
  // Compare both edges from the same rendered layout.
  await expect
    .poll(() =>
      header.evaluate((bar) => {
        const reset = bar.querySelector('.reset-view');
        const search = bar.querySelector('.search-field');
        return reset && search
          ? search.getBoundingClientRect().left - reset.getBoundingClientRect().right
          : -1;
      }),
    )
    .toBeGreaterThanOrEqual(0);
  await expect(header.getByLabel('导出照片副本')).toBeInViewport({ ratio: 1 });
  await reset.click();
  await expect(page.getByRole('heading', { name: '所有照片 2', exact: true })).toBeVisible();
  await expect(page.getByRole('note', { name: '扫描范围' })).toBeHidden();
  await page.getByText('已跳过 6 个文件', { exact: true }).click();
  await expect(page.getByRole('note', { name: '扫描范围' })).toBeInViewport({ ratio: 1 });
});

test('video branch, selection, ratings, player and exports stay scoped to videos', async ({
  page,
}) => {
  await mixedFolder(page, 2, true);
  const nav = page.getByRole('navigation', { name: '资料库' });
  await nav.getByRole('button', { name: /^所有视频.*1$/ }).click();
  await expect(page.getByLabel('视频网格')).toContainText('1:23');
  await page.getByRole('button', { name: '选择 trip.mov' }).click();
  await page.keyboard.press('5');
  await nav.getByRole('button', { name: /^精选视频.*1$/ }).click();
  await expect(page.locator('.photo-card .rating-badge')).toHaveText('5');
  await page.getByRole('button', { name: '查看 trip.mov' }).dblclick();
  expect(await page.evaluate(() => sessionStorage.getItem('playing'))).toBe('["video-1"]');
  await page.evaluate(() =>
    (window as any).movieEvent({ id: 'video-1', action: 'rate', rating: 0 }),
  );
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem('playerSaved')))
    .toBe('["video-1",0]');
  await nav.getByRole('button', { name: /^淘汰视频.*1$/ }).click();
  await expect(page.locator('.photo-card .rating-badge')).toHaveText('淘汰候选');
  await page.getByRole('button', { name: '导出视频副本' }).click();
  const dialog = page.getByRole('dialog', { name: '导出视频副本' });
  await expect(dialog.getByText(/Clips\/trip.mov/)).toBeVisible();
  await expect(dialog).not.toContainText('sample-');
  await dialog.getByRole('tab', { name: '日期城市水印' }).click();
  await expect(page.getByRole('heading', { name: '导出视频' })).toBeVisible();
  await page.getByLabel('关闭水印').click();
  await nav.getByRole('button', { name: /^所有照片/ }).click();
  await expect(page.getByRole('heading', { name: '所有照片 2' })).toBeVisible();
  await nav.getByRole('button', { name: /^所有视频/ }).click();
  await expect(page.getByRole('button', { name: '选择 trip.mov' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.getByRole('button', { name: 'Clips', exact: true }).click();
  await expect(page.getByLabel('视频网格')).toContainText('trip.mov');
});
