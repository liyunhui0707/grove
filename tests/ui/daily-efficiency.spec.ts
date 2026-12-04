import { test, expect, type Page } from '@playwright/test';
import { savedView } from './saved-view';

async function installLibrary(page: Page, videoCount = 0) {
  await page.route('http://grove.localhost/**', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"><path fill="#617b68" d="M0 0h320v240H0z"/></svg>',
    }),
  );
  await page.addInitScript((videoCount) => {
    const assets = Array.from({ length: 3000 }, (_, i) => ({
      id: `photo-${i}`,
      folderId: 1,
      name: `照片_${String(i).padStart(5, '0')}.jpg`,
      relative: `照片_${String(i).padStart(5, '0')}.jpg`,
      width: 320,
      height: 240,
      bytes: 10000,
      modified: i === 2 ? Date.UTC(2022, 0, 1) : i,
      captured: i === 0 ? '2024:01:02 10:00:00' : i === 1 ? '2020-01-02T10:00:00Z' : null,
      rating: JSON.parse(localStorage.getItem(`rating-${i}`) || 'null'),
      revision: 0,
      format: 'jpg',
    }));
    const videos = assets.slice(0, videoCount).map((asset, i) => ({
      ...asset,
      id: `video-${i}`,
      name: `clip-${String(i).padStart(2, '0')}.mp4`,
      relative: `clip-${String(i).padStart(2, '0')}.mp4`,
      format: 'mp4',
    }));
    const library = new Map([...assets, ...videos].map((asset) => [asset.id, asset]));
    const undoHistory = new Map<string, { id: string; before: number | null }[]>();
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        unregisterCallback: () => {},
        convertFileSrc: () => 'http://grove.localhost/generated-photo',
        invoke: async (cmd: string, args: Record<string, any> = {}) => {
          if (cmd === 'register_style_exit_guard' || cmd === 'record_startup_stage') return;
          if (cmd === 'export_history') return [];
          if (cmd === 'load_workspace')
            return JSON.parse(localStorage.getItem('workspace') || 'null');
          if (cmd === 'resume_workspace' || cmd === 'choose_folder')
            return { id: 1, name: 'Generated 3000', demo: false };
          if (cmd === 'save_workspace') {
            localStorage.setItem(
              'workspace',
              JSON.stringify({ folderId: 1, name: 'Generated 3000', view: args.view }),
            );
            return;
          }
          if (cmd === 'scan_folder') {
            for (let i = 0; i < assets.length; i += 64) {
              args.onEvent.onmessage({ kind: 'batch', items: assets.slice(i, i + 64) });
              if (localStorage.getItem('delayed-scan'))
                await new Promise((resolve) => setTimeout(resolve, 10));
            }
            if (videoCount) {
              args.onEvent.onmessage({
                kind: 'videos',
                items: videos,
              });
            }
            args.onEvent.onmessage({ kind: 'done', count: 3000, warnings: [] });
            return;
          }
          if (cmd === 'video_card') return { seconds: 1, poster: null };
          if (cmd === 'cancel_scan') return;
          if (cmd === 'play_videos') {
            Object.assign(window, { movieEvent: args.onEvent.onmessage });
            args.onEvent.onmessage({ id: args.ids[args.index], action: 'select' });
            return;
          }
          if (cmd === 'player_rated') {
            sessionStorage.setItem('ack', JSON.stringify(args));
            return;
          }
          if (cmd === 'close_video_player') return;
          if (cmd === 'undo_rating') {
            const previous = undoHistory.get(args.token)!;
            return {
              token: args.token,
              changes: previous.map(({ id, before }) => {
                const asset = library.get(id)!;
                const after = asset.rating;
                asset.rating = before;
                return { id, before: after, after: before, revision: ++asset.revision };
              }),
            };
          }
          if (cmd === 'set_rating') {
            const token = String(undoHistory.size);
            undoHistory.set(
              token,
              args.ids.map((id: string) => ({ id, before: library.get(id)!.rating })),
            );
            localStorage.setItem('rated-ids', JSON.stringify(args.ids));
            return {
              token,
              changes: args.ids.map((id: string) => {
                const a = library.get(id)!;
                const before = a.rating;
                a.rating = args.rating;
                a.revision++;
                localStorage.setItem(`rating-${id.split('-')[1]}`, JSON.stringify(a.rating));
                return { id, before, after: a.rating, revision: a.revision };
              }),
            };
          }
          throw Error(`Unhandled ${cmd}`);
        },
      },
    });
  }, videoCount);
}

const name = (n: number) => `照片_${String(n).padStart(5, '0')}.jpg`;
const openPhoto = (page: Page, n: number) =>
  page.getByRole('button', { name: `查看 ${name(n)}`, exact: true });
const choosePhoto = (page: Page, n: number) =>
  page.getByRole('button', { name: `选择 ${name(n)}`, exact: true });
async function begin(page: Page) {
  await installLibrary(page);
  await page.goto('/');
  await page
    .locator('.welcome')
    .getByRole('button', { name: '打开媒体文件夹', exact: true })
    .click();
  await expect(page.getByRole('button', { name: '所有照片 3000', exact: true })).toBeVisible();
}
async function walk(page: Page, n: number) {
  await openPhoto(page, 0).dblclick();
  for (let i = 0; i < n; i++) await page.keyboard.press('ArrowRight');
  await expect(page.locator('.photo-pane')).toContainText(name(n));
}
async function visibleTogether(page: Page, indices: number[]) {
  const viewport = await page.getByLabel('照片网格').boundingBox();
  if (!viewport) return false;
  for (const n of indices) {
    if (!(await openPhoto(page, n).count())) return false;
    const box = await openPhoto(page, n).boundingBox();
    if (!box || box.y < viewport.y || box.y + box.height > viewport.y + viewport.height)
      return false;
  }
  return true;
}

// Small windows may have a grid shorter than a user-sized thumbnail.
// Require the maximum possible visible height, rather than changing density.
async function maximallyVisible(page: Page, n: number) {
  if (!(await openPhoto(page, n).count())) return false;
  const box = await openPhoto(page, n).boundingBox();
  const viewport = await page.getByLabel('照片网格').boundingBox();
  if (!box || !viewport) return false;
  const shown = Math.max(
    0,
    Math.min(box.y + box.height, viewport.y + viewport.height) - Math.max(box.y, viewport.y),
  );
  return (
    shown >= Math.min(box.height, viewport.height) - 2 &&
    box.x >= viewport.x &&
    box.x + box.width <= viewport.x + viewport.width + 1
  );
}

test('row arrows follow the displayed columns in photo and video grids', async ({ page }) => {
  await installLibrary(page, 11);
  await page.goto('/');
  await page.locator('.welcome').getByRole('button', { name: '打开媒体文件夹' }).click();
  const columns = () => page.locator('.photo-row').first().locator('.photo-card').count();
  const selected = page.locator('.photo-card.selected.focused');
  await openPhoto(page, 1).click();
  await page.keyboard.press('ArrowUp');
  await expect(selected).toContainText(name(1));
  const wide = await columns();
  await page.keyboard.press('ArrowDown');
  await expect(selected).toContainText(name(1 + wide));
  await expect(openPhoto(page, 1 + wide)).toBeFocused();
  await page.setViewportSize({ width: 1000, height: 650 });
  await expect.poll(columns).toBeLessThan(wide);
  const narrow = await columns();
  for (let row = 1; row <= 8; row++) {
    await page.keyboard.press('ArrowDown');
    const index = 1 + wide + row * narrow;
    await expect(selected).toContainText(name(index));
    await expect.poll(() => maximallyVisible(page, index)).toBe(true);
  }
  await page.keyboard.press('ArrowUp');
  await expect(selected).toContainText(name(1 + wide + 7 * narrow));

  await page.setViewportSize({ width: 1440, height: 960 });
  await page.getByRole('button', { name: '所有视频 11', exact: true }).click();
  await expect.poll(columns).toBe(wide);
  const lastRowStart = Math.floor(10 / wide) * wide;
  const above = lastRowStart - 1;
  await page
    .getByRole('button', { name: `查看 clip-${String(above).padStart(2, '0')}.mp4` })
    .click();
  await page.keyboard.press('ArrowDown');
  await expect(selected).toContainText('clip-10.mp4');
  await page.keyboard.press('ArrowDown');
  await expect(selected).toContainText('clip-10.mp4');
  await page.keyboard.press('ArrowUp');
  await expect(selected).toContainText(`clip-${String(10 - wide).padStart(2, '0')}.mp4`);
});

for (const medium of ['照片', '视频'] as const) {
  test(`horizontal arrows keep the selected ${medium} visible across both row boundaries`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1100, height: 650 });
    await installLibrary(page, 42);
    await page.goto('/');
    await page.locator('.welcome').getByRole('button', { name: '打开媒体文件夹' }).click();
    if (medium === '视频') await page.getByRole('button', { name: '所有视频 42' }).click();
    const grid = page.getByLabel(medium + '网格');
    const columns = await grid.locator('.photo-row').first().locator('.photo-card').count();
    expect(columns).toBeGreaterThan(1);
    const id = (n: number) => `${medium === '视频' ? 'video' : 'photo'}-${n}`;
    const selected = grid.locator('.photo-card.selected.focused');
    const offset = () => grid.evaluate((el) => el.scrollTop);
    await grid.locator('.photo-open').first().click();
    for (const direction of [1, -1]) {
      for (let step = 1; step <= columns * 5; step++) {
        const index = direction === 1 ? step : columns * 5 - step;
        await page.keyboard.press(direction === 1 ? 'ArrowRight' : 'ArrowLeft');
        await expect(selected).toHaveAttribute('data-asset-id', id(index));
        await expect(selected.locator('.photo-open')).toBeInViewport({ ratio: 0.99 });
      }
      if (direction === 1) expect(await offset()).toBeGreaterThan(0);
      else expect(await offset()).toBe(0);
    }
    await expect(selected.locator('.photo-open')).toBeFocused();
  });
}

for (const video of [false, true]) {
  test(`continuous ${video ? 'video' : 'photo'} review returns focus and undoes the exact unrated item`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1100, height: 650 });
    await installLibrary(page, 42);
    await page.goto('/');
    await page.locator('.welcome').getByRole('button', { name: '打开媒体文件夹' }).click();
    if (video) await page.getByRole('button', { name: '所有视频 42' }).click();
    await page
      .getByRole('button', { name: video ? '未评分 42' : '未评分 3000', exact: true })
      .click();
    const id = (index: number) => (video ? 'video-' : 'photo-') + index;
    const grid = page.getByLabel(video ? '视频网格' : '照片网格');
    const card = grid.locator('.selected.focused .photo-open');
    const check = async (index: number) => {
      await expect(card.locator('..')).toHaveAttribute('data-asset-id', id(index));
      await expect(card).toBeFocused();
      await expect(card).toBeInViewport({ ratio: 0.99 });
    };
    const player = (action: string, index: number, rating?: number) =>
      page.evaluate((event) => (window as any).movieEvent(event), {
        action,
        id: id(index),
        rating,
      });
    await grid.locator('.photo-open').first().dblclick();
    if (video) await player('select', 40);
    else for (let i = 0; i < 40; i++) await page.keyboard.press('ArrowRight');
    if (video) await player('closed', 40);
    else await page.keyboard.press('Escape');
    await check(40);
    await page.keyboard.press('ArrowRight');
    await check(41);
    await page.keyboard.press('Enter');
    const next = video ? 0 : 42;
    if (video) {
      await player('rate', 41, 0);
      await expect
        .poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem('ack') || '{}')))
        .toMatchObject({ id: id(41), rating: 0, advance: true, next: id(next) });
      await player('select', next);
      await player('closed', next);
    } else {
      await page.keyboard.press('0');
      await expect(page.locator('.photo-pane')).toContainText(name(next));
      await page.keyboard.press('Escape');
    }
    await check(next);
    await expect(page.getByLabel('评分筛选')).toHaveValue('unreviewed');
    expect(await page.evaluate(() => localStorage.getItem('rated-ids'))).toBe(
      JSON.stringify([id(41)]),
    );
    await page.keyboard.press('Meta+z');
    await check(41);
    await expect(
      page.getByRole('button', { name: video ? '未评分 42' : '未评分 3000', exact: true }),
    ).toBeVisible();
    await expect(grid.locator('.selected.focused')).toContainText('未评分');
  });
}

for (const video of [false, true]) {
  test(`selected batch and time sources survive ${video ? 'video' : 'photo'} review`, async ({
    page,
  }) => {
    await installLibrary(page, 5);
    await page.goto('/');
    await page.locator('.welcome').getByRole('button', { name: '打开媒体文件夹' }).click();
    if (video) await page.getByRole('button', { name: '所有视频 5', exact: true }).click();
    const medium = video ? '视频' : '照片';
    const grid = page.getByLabel(medium + '网格');
    const card = (n: number) => grid.locator(`[data-asset-id="${video ? 'video' : 'photo'}-${n}"]`);
    for (const n of [0, 1, 2]) await card(n).locator('.select-photo').click();
    await page.getByRole('button', { name: '查看已选', exact: true }).click();
    await page.getByLabel('排序方式').selectOption('date');
    await expect(grid.locator('.sort-time')).toHaveText([
      /^拍摄时间/,
      /^文件修改时间/,
      /^拍摄时间/,
    ]);
    await expect(grid.locator('.photo-card').nth(1)).toHaveAttribute(
      'data-asset-id',
      video ? 'video-2' : 'photo-2',
    );
    await card(0).locator('.photo-open').dblclick();
    if (video) {
      await page.evaluate(() => {
        const emit = (window as any).movieEvent;
        emit({ action: 'select', id: 'video-2' });
        emit({ action: 'closed', id: 'video-2' });
      });
    } else {
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Escape');
    }
    await expect(card(2).locator('.photo-open')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(card(1).locator('.photo-open')).toBeFocused();
    await expect(grid.locator('.selected')).toHaveCount(3);
    await page.getByRole('button', { name: '导出' + medium + '副本', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '导出' + medium + '副本' });
    for (const n of [0, 1, 2])
      await expect(dialog).toContainText(video ? `clip-0${n}.mp4` : name(n));
  });
}
test('return task locates the last reviewed occurrence before comparison and picks export', async ({
  page,
}) => {
  await begin(page);
  await walk(page, 40);
  await page.getByRole('checkbox', { name: '评分后下一张' }).uncheck();
  await page.locator('.pane-name').click();
  await page.keyboard.press('4');
  await expect
    .poll(() => savedView(page))
    .toMatchObject({ mode: 'review', active: 'photo-40', autoAdvance: false });
  await page.reload();
  await expect(page.locator('.photo-pane')).toContainText(name(40));
  await page.keyboard.press('Escape');
  const baseline = process.env.MG_RECORD_BASELINE === '1';
  let scrolls = 0;
  if (baseline) {
    const grid = page.getByLabel('照片网格');
    const box = (await grid.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    while (!(await visibleTogether(page, [40, 41])) && scrolls < 20) {
      const before = await grid.evaluate((el) => el.scrollTop);
      await page.mouse.wheel(0, 600);
      await expect.poll(() => grid.evaluate((el) => el.scrollTop)).not.toBe(before);
      scrolls++;
    }
    expect(scrolls).toBeGreaterThan(0);
  }
  await expect.poll(() => visibleTogether(page, [40, 41])).toBe(true);
  await expect(page.locator('.photo-card.focused')).toContainText(name(40));
  await expect.poll(() => savedView(page)).toMatchObject({ mode: 'grid', active: 'photo-40' });
  await page.reload();
  await expect.poll(() => visibleTogether(page, [40, 41])).toBe(true);
  expect(await page.locator('.photo-card').count()).toBeLessThan(60);
  await openPhoto(page, 40).click();
  await choosePhoto(page, 41).click();
  await page.keyboard.press('c');
  await expect(page.locator('.photo-pane')).toHaveCount(2);
  await page.getByRole('region', { name: `比较照片 ${name(41)}`, exact: true }).click();
  await page.keyboard.press('5');
  await expect(page.locator('.photo-pane.active-pane .pane-name')).toContainText(name(41));
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '精选照片 2', exact: true }).click();
  await page.getByRole('button', { name: '导出照片副本', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '导出照片副本' });
  await expect(dialog).toContainText(name(40));
  await expect(dialog).toContainText(name(41));
  await expect(dialog).toContainText('2 张');
  const ratings = await page.evaluate(() => [
    localStorage.getItem('rating-40'),
    localStorage.getItem('rating-41'),
    localStorage.getItem('rating-0'),
  ]);
  expect(ratings).toEqual(['4', '5', null]);
  await page.screenshot({
    path: `.local/daily-efficiency-stage/${baseline ? 'baseline' : 'improved'}-export.png`,
  });
  console.log(
    `DAILY_EFFICIENCY ${JSON.stringify({ variant: baseline ? 'baseline' : 'improved', assets: 3000, reviewedIndex: 40, commonNavigationKeys: 40, locateScrollGestures600px: scrolls, comparisonRatings: [4, 5], unrelatedUnreviewed: true, exportPlanPhotos: 2 })}`,
  );
});

test('return button reveals the current identity after a narrow dark layout change and selects it', async ({
  page,
}) => {
  await begin(page);
  await walk(page, 27);
  await page.setViewportSize({ width: 960, height: 640 });
  await page.getByRole('button', { name: '切换暗色主题' }).click();
  await page.getByRole('button', { name: '返回照片', exact: true }).click();
  await expect.poll(() => maximallyVisible(page, 27)).toBe(true);
  await expect(choosePhoto(page, 27)).toHaveAttribute('aria-pressed', 'true');
  await expect(openPhoto(page, 27).locator('img')).toHaveJSProperty('naturalWidth', 320);
  await page.screenshot({ path: '.local/daily-efficiency-stage/return-dark-small.png' });
  const grid = page.getByLabel('照片网格');
  await grid.evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect.poll(() => maximallyVisible(page, 0)).toBe(true);
  // A later rating update must not pull a user who scrolled away back to the old target.
  await openPhoto(page, 0).click();
  await page.keyboard.press('2');
  await expect.poll(() => maximallyVisible(page, 0)).toBe(true);
});

test('return never clears a filter to reveal a photo that just left it', async ({ page }) => {
  await begin(page);
  await page.getByRole('button', { name: '未评分 3000', exact: true }).click();
  await walk(page, 0);
  await page.getByRole('checkbox', { name: '评分后下一张' }).uncheck();
  await page.locator('.pane-name').click();
  await page.keyboard.press('0');
  await expect
    .poll(() => savedView(page))
    .toMatchObject({ mode: 'review', active: 'photo-0', autoAdvance: false });
  await page.keyboard.press('Escape');
  await expect(page.getByLabel('评分筛选')).toHaveValue('unreviewed');
  await expect(openPhoto(page, 0)).toHaveCount(0);
  await expect(openPhoto(page, 1)).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => localStorage.getItem('rated-ids'))).toBe('["photo-0"]');
});

test('comparison return reveals the replaced active pane and keeps the exact selection', async ({
  page,
}) => {
  await begin(page);
  await choosePhoto(page, 0).click();
  await choosePhoto(page, 1).click();
  await page.keyboard.press('c');
  await page.getByRole('region', { name: `比较照片 ${name(1)}`, exact: true }).click();
  for (let i = 0; i < 40; i++) await page.keyboard.press(']');
  await expect(page.locator('.photo-pane.active-pane')).toContainText(name(41));
  await page.keyboard.press('Escape');
  await expect(openPhoto(page, 41)).toBeInViewport({ ratio: 1 });
  await expect(choosePhoto(page, 41)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.statusbar')).toContainText('已选择 2 张');
});

test('grid resume waits for streamed scan and measured columns before restoring a clamped offset', async ({
  page,
}) => {
  await installLibrary(page);
  await page.addInitScript(() => {
    localStorage.setItem('delayed-scan', 'true');
    // Hold the final spacer layout for two frames, as if the last streamed
    // batch's size had not reached layout when the restore command runs.
    const observer = new MutationObserver((records) => {
      const complete = [...document.querySelectorAll('button')].some(
        (button) => button.textContent?.replace(/\s/g, '') === '所有照片3000',
      );
      if (!complete) return;
      for (const record of records) {
        const spacer = record.target as HTMLElement;
        if (!spacer.parentElement?.classList.contains('gallery-viewport')) continue;
        const finalHeight = spacer.style.height;
        if (!(parseFloat(finalHeight) > 1000)) continue;
        observer.disconnect();
        (window as any).__heldGridLayout = true;
        const overflow = spacer.style.overflow;
        spacer.style.height = `${parseFloat(finalHeight) * 0.97}px`;
        spacer.style.overflow = 'hidden';
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            spacer.style.height = finalHeight;
            spacer.style.overflow = overflow;
          }),
        );
        break;
      }
    });
    observer.observe(document, {
      subtree: true,
      attributes: true,
      attributeFilter: ['style'],
    });
    if (!localStorage.getItem('workspace'))
      localStorage.setItem(
        'workspace',
        JSON.stringify({
          folderId: 1,
          name: 'Generated 3000',
          view: {
            mode: 'grid',
            active: 'photo-2999',
            filter: 'all',
            sort: 'name',
            search: '',
            size: 200,
            autoAdvance: true,
            theme: 'light',
            offset: 1000000,
          },
        }),
      );
  });
  await page.setViewportSize({ width: 1720, height: 1050 });
  await page.goto('/');
  await expect(page.getByRole('button', { name: '所有照片 3000', exact: true })).toBeVisible();
  try {
    await expect.poll(() => maximallyVisible(page, 2999)).toBe(true);
  } catch (error) {
    const geometry = await page.getByLabel('照片网格').evaluate((grid) => {
      const card = grid.querySelector('[aria-label="查看 照片_02999.jpg"]');
      return {
        top: grid.scrollTop,
        height: grid.scrollHeight,
        viewport: grid.clientHeight,
        spacer: (grid.firstElementChild as HTMLElement)?.style.height,
        grid: grid.getBoundingClientRect().toJSON(),
        card: card?.getBoundingClientRect().toJSON(),
        workspace: JSON.parse(localStorage.getItem('workspace') || 'null'),
      };
    });
    await test.info().attach('grid-resume-geometry', {
      body: JSON.stringify(geometry),
      contentType: 'application/json',
    });
    throw error;
  }
  expect(await page.evaluate(() => (window as any).__heldGridLayout)).toBe(true);
  const grid = page.getByLabel('照片网格');
  await expect.poll(() => grid.evaluate((el) => el.scrollTop)).toBeGreaterThan(1000);
  await expect
    .poll(() => grid.evaluate((el) => Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop)))
    .toBeLessThanOrEqual(1);
  await grid.evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect.poll(() => grid.evaluate((el) => el.scrollTop)).toBe(0);
  await expect
    .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('workspace')!).view.offset))
    .toBe(0);
  await page.reload();
  await expect(page.getByRole('button', { name: '所有照片 3000', exact: true })).toBeVisible();
  await expect(openPhoto(page, 0)).toBeInViewport();
  await expect.poll(() => grid.evaluate((el) => el.scrollTop)).toBe(0);
});

test('streamed grid resume keeps saved browsing offset instead of forcing the active photo', async ({
  page,
}) => {
  await installLibrary(page);
  await page.addInitScript(() => {
    localStorage.setItem('delayed-scan', 'true');
    localStorage.setItem(
      'workspace',
      JSON.stringify({
        folderId: 1,
        name: 'Generated 3000',
        view: {
          mode: 'grid',
          active: 'photo-2999',
          filter: 'all',
          sort: 'name',
          search: '',
          size: 260,
          autoAdvance: false,
          theme: 'dark',
          offset: 5000,
        },
      }),
    );
  });
  await page.goto('/');
  await expect(page.getByRole('button', { name: '所有照片 3000', exact: true })).toBeVisible();
  await expect.poll(() => page.getByLabel('照片网格').evaluate((el) => el.scrollTop)).toBe(5000);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await openPhoto(page, 2999).count()).toBe(0);
  expect(await page.evaluate(() => localStorage.getItem('rated-ids'))).toBeNull();
});

test('an empty restored search does not leave a scroll request for a later filter change', async ({
  page,
}) => {
  await installLibrary(page);
  await page.addInitScript(() => {
    localStorage.setItem('delayed-scan', 'true');
    localStorage.setItem(
      'workspace',
      JSON.stringify({
        folderId: 1,
        name: 'Generated 3000',
        view: {
          mode: 'grid',
          active: 'photo-2999',
          filter: 'all',
          sort: 'name',
          search: 'no-match',
          size: 200,
          autoAdvance: true,
          theme: 'light',
          offset: 5000,
        },
      }),
    );
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '没有符合条件的照片' })).toBeVisible();
  await page.getByRole('textbox', { name: '搜索照片' }).fill('');
  await expect(page.getByRole('button', { name: '所有照片 3000', exact: true })).toBeVisible();
  await expect(openPhoto(page, 0)).toBeInViewport();
  await expect.poll(() => page.getByLabel('照片网格').evaluate((el) => el.scrollTop)).toBe(0);
});

test('sidebar reflow keeps the visible selection and remembers its setting', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await begin(page);
  const grid = page.getByLabel('照片网格');
  const expanded = (await grid.boundingBox())!;
  expect(expanded.y).toBeLessThan(90);
  const columns = () => page.locator('.photo-row').first().locator('.photo-card').count();
  const before = await columns();
  await grid.evaluate((el) => {
    el.scrollTop = 40000;
  });
  const target = grid.locator('.photo-open').filter({ visible: true });
  await expect
    .poll(async () => await target.first().getAttribute('aria-label'))
    .not.toBe('查看 照片_00000.jpg');
  const inView = await grid.evaluate((el) => {
    const bounds = el.getBoundingClientRect();
    return Array.from(el.querySelectorAll<HTMLButtonElement>('.photo-open'))
      .find((button) => {
        const rect = button.getBoundingClientRect();
        return rect.top >= bounds.top && rect.bottom <= bounds.bottom;
      })
      ?.getAttribute('aria-label');
  });
  expect(inView).toBeTruthy();
  const chosen = page.getByRole('button', { name: inView!, exact: true });
  await chosen.click();
  await page.getByRole('button', { name: '隐藏侧栏' }).press('Enter');
  await expect(page.getByRole('button', { name: '显示侧栏' })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  await expect.poll(columns).toBeGreaterThan(before);
  await expect(chosen).toBeInViewport({ ratio: 0.98 });
  await expect(chosen.locator('..')).toHaveClass(/selected/);
  await page.reload();
  await expect(page.getByRole('button', { name: '显示侧栏' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: '资料库' })).toBeHidden();
  await page.getByRole('button', { name: '显示侧栏' }).click();
  await expect(page.getByRole('navigation', { name: '资料库' })).toBeVisible();
});
