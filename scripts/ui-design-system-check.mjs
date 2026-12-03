// C6 / C10: 全站 UI 设计系统守卫 —— 防止后续页面改版覆盖全局配色、毛玻璃顶栏、统一圆角/控件高度、页面标题与 Favicon。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appDir = path.join(rootDir, 'app');

const read = (relPath) => fs.readFileSync(path.join(rootDir, relPath), 'utf8');

// 1. 品牌 Favicon 与服务端 MIME/路由校验
const faviconPath = path.join(appDir, 'assets', 'favicon.svg');
assert.ok(fs.existsSync(faviconPath), 'app/assets/favicon.svg 必须存在');
const faviconSvg = fs.readFileSync(faviconPath, 'utf8').trim();
assert.ok(faviconSvg.startsWith('<svg'), 'favicon.svg 必须是合法 SVG');

const serverJs = read('src/server.mjs');
assert.match(serverJs, /'\.svg'\s*:\s*'image\/svg\+xml'/, 'server.mjs 必须配置 .svg MIME');
assert.match(serverJs, /p === '\/favicon\.ico'/, 'server.mjs 必须提供 /favicon.ico 兼容路由');

// 2. 全站 7 页 <title>、workspace-theme.css、workspace-nav.js、favicon 统一校验
const expectedTitles = [
  ['app/land.html', '工作台总览 · Market Dashboard'],
  ['app/stock.html', '股票监控 · Market Dashboard'],
  ['app/tracker.html', '杠杆 ETF 追踪 · Market Dashboard'],
  ['app/assets/rsi6.html', 'RSI6 扫描器 · Market Dashboard'],
  ['app/radar.html', '机会雷达 · Market Dashboard'],
  ['app/macro.html', '宏观看板 · Market Dashboard'],
  ['app/control.html', '控制中心 · Market Dashboard'],
];

for (const [rel, expectedTitle] of expectedTitles) {
  const html = read(rel);
  const m = html.match(/<title>([^<]+)<\/title>/i);
  assert.ok(m, `${rel} 缺少 <title>`);
  assert.equal(m[1].trim(), expectedTitle, `${rel} <title> 必须为 "${expectedTitle}"，实际为 "${m[1].trim()}"`);
  assert.match(html, /workspace-theme\.css/, `${rel} 必须引入 workspace-theme.css`);
  assert.match(html, /\/assets\/workspace-nav\.js/, `${rel} 必须引入 /assets/workspace-nav.js`);
  assert.match(html, /rel="icon"[^>]*href="\/assets\/favicon\.svg"/, `${rel} 必须引入 /assets/favicon.svg`);
}

// 3. 单一令牌真值源校验（workspace-theme.css）
const themeCss = read('app/workspace-theme.css');
assert.match(themeCss, /--ws-blue\s*:\s*#4843b2\s*;/, 'workspace-theme.css 必须锁定 --ws-blue: #4843b2');
assert.match(themeCss, /--ws-radius\s*:\s*16px\s*;/, 'workspace-theme.css 必须锁定主卡片圆角 --ws-radius: 16px');
assert.match(themeCss, /--glass-radius\s*:\s*16px\s*;/, 'workspace-theme.css 必须锁定 --glass-radius: 16px');
assert.match(themeCss, /--ws-radius-sm\s*:\s*8px\s*;/, 'workspace-theme.css 必须锁定控件圆角 --ws-radius-sm: 8px');
assert.match(themeCss, /--ws-control\s*:\s*32px\s*;/, 'workspace-theme.css 必须锁定标准控件高度 --ws-control: 32px');
assert.match(themeCss, /--ws-control-sm\s*:\s*28px\s*;/, 'workspace-theme.css 必须锁定紧凑控件高度 --ws-control-sm: 28px');

// 不允许出现只定义在少数页面作用域的 --ws-blue 覆写或关闭全局渐变的规则
assert.equal(
  (themeCss.match(/--ws-blue\s*:/g) || []).length,
  1,
  'workspace-theme.css 只能在一处根令牌中定义 --ws-blue，避免多层覆盖打架'
);
assert.doesNotMatch(
  themeCss,
  /:is\([^)]*(stock-workspace|radar-workspace|tracker-workspace|land-workspace|rsi-workspace|macro-workspace|control-workspace)[^)]*\)[^{]*\{[^}]*background-image\s*:\s*none/,
  '禁止针对特定页面关闭全站背景渐变'
);
assert.doesNotMatch(
  themeCss,
  /\.(stock|radar|tracker|land|rsi|macro|control)-workspace[^{]*header\.workspace-header\s*\{/,
  '禁止针对特定页面覆盖全局毛玻璃 header.workspace-header 样式'
);

// 4. 页面级样式表与内联样式不得覆写全局壳层或添加强调色条
const pageStyleFiles = [
  'app/land.css',
  'app/stock.css',
  'app/tracker.css',
  'app/radar.css',
  'app/assets/rsi6.css',
];

function checkPageCssText(label, css) {
  assert.doesNotMatch(css, /header\.workspace-header/i, `${label} 不得覆盖 header.workspace-header`);
  assert.doesNotMatch(css, /--ws-blue\s*:/i, `${label} 不得重定义 --ws-blue`);
  assert.doesNotMatch(css, /background-image\s*:\s*none/i, `${label} 不得清除背景渐变`);
  assert.doesNotMatch(css, /border-left\s*:\s*[2-9]px\s+solid/i, `${label} 禁止左侧强调色条`);
  assert.doesNotMatch(css, /border-right\s*:\s*[2-9]px\s+solid/i, `${label} 禁止右侧强调色条`);
}

for (const rel of pageStyleFiles) {
  checkPageCssText(rel, read(rel));
}

for (const rel of ['app/macro.html', 'app/control.html']) {
  const html = read(rel);
  const styleMatch = html.match(/<style>([\s\S]*?)<\/style>/i);
  assert.ok(styleMatch, `${rel} 期望包含 <style> 块`);
  checkPageCssText(rel, styleMatch[1]);
}

console.log('PASS: UI design system, titles, favicon, single-source tokens, and anti-drift guards.');
