// Consolidated panel stylesheet emitted once in <head> for the app shell.
// Keeping all panel page styles in <head> avoids re-sending ~45 KB of CSS per soft
// navigation and prevents style-recalculation flashes when swapping <main> fragments.
// Every motion curve, duration, and press scale follows DESIGN.md in unicorn-internal and better-ui.

// Kept as a plain literal list to avoid a circular import with panel-board.ts -> ui.ts -> panel-styles.ts.
const WIDGET_IDS = ["due", "changes", "units", "briefs", "plan", "grades", "agents", "profile", "calls"] as const;

const WIDGET_VT_NAMES = WIDGET_IDS
  .map((id) => `.board.editing .widget[data-widget=${id}]{view-transition-name:w-${id}}`)
  .join("\n");

export const PANEL_HEAD_CSS = `
/* --- Linear-grade motion, top progress bar, toast, command palette & micro-interactions --- */
:root{--ease-spring:cubic-bezier(.2,0,0,1)}

/* Razor-thin top progress bar (only appears if a cold fetch takes >100ms) */
.u-progress{position:fixed;top:0;left:0;right:0;height:2px;z-index:120;pointer-events:none;opacity:0;transform-origin:left;transform:scaleX(0);background:var(--fg);transition:opacity .16s ease-out,transform .28s var(--ease-out)}
.u-progress.is-active{opacity:1}
.u-progress.is-done{opacity:0;transform:scaleX(1);transition:transform .16s var(--ease-out),opacity .2s ease-out .08s}

/* Sidebar search shortcut hint */
.side-search{position:relative;transition:box-shadow .15s var(--ease-out)}
.side-search:focus-within{box-shadow:0 0 0 2px var(--fg)}
.side-kbd{display:inline-flex;align-items:center;justify-content:center;height:20px;padding:0 5px;border-radius:6px;background:var(--surface-2);color:var(--muted);font-family:inherit;font-size:11px;font-weight:500;letter-spacing:.01em;flex:none;cursor:pointer;user-select:none;box-shadow:inset 0 0 0 1px var(--border);transition:background-color .14s ease-out,color .14s ease-out}
.side-kbd:hover{background:var(--default);color:var(--fg)}

/* Sidebar navigation polish */
.nav{position:relative}
.nav a{position:relative;transition:background-color .14s var(--ease-out),color .14s var(--ease-out),transform .15s var(--ease-out)}
.nav a:active{transform:scale(.98)}
.nav a.is-nav-pending{background:color-mix(in oklab,var(--default) 85%,transparent);font-weight:500}

/* Subtle GPU-composited content entrance on soft swaps & plan switching */
@keyframes u-view-fade{from{opacity:0;transform:translateY(3px)}to{opacity:1;transform:none}}
@keyframes u-slide-next{from{opacity:0;transform:translateX(8px)}to{opacity:1;transform:none}}
@keyframes u-slide-prev{from{opacity:0;transform:translateX(-8px)}to{opacity:1;transform:none}}
.u-enter{animation:u-view-fade .14s var(--ease-out) both}
.u-slide-next{animation:u-slide-next .15s var(--ease-out) both}
.u-slide-prev{animation:u-slide-prev .15s var(--ease-out) both}

/* Sliding active thumb inside segmented controls (.filters) */
.filters{position:relative;isolation:isolate}
.filters .seg-thumb{position:absolute;top:4px;left:0;height:28px;border-radius:999px;background:var(--surface);box-shadow:var(--shadow);z-index:0;pointer-events:none;transition:transform .2s var(--ease-out),width .2s var(--ease-out),opacity .14s ease-out;will-change:transform,width}
@media (prefers-color-scheme:dark){.filters .seg-thumb{background:#46464c}}
.filters a{position:relative;z-index:1;transition:color .14s var(--ease-out),transform .15s var(--ease-out)}
.filters a:active{transform:scale(.96)}
.filters.has-thumb a[aria-current=true]{background:transparent;box-shadow:none}

/* Contextual copy icon cross-fade (better-ui: scale 0.25->1, opacity 0->1, blur 4px->0) */
[data-copy]{position:relative}
[data-copy] .i{transition:transform .2s var(--ease-spring),opacity .2s var(--ease-spring),filter .2s var(--ease-spring)}
[data-copy].is-copied .i{animation:u-icon-swap .24s var(--ease-spring) both}
@keyframes u-icon-swap{from{opacity:0;transform:scale(.25);filter:blur(4px)}to{opacity:1;transform:scale(1);filter:blur(0)}}

/* Tactile button spin when syncing */
@keyframes u-spin{to{transform:rotate(360deg)}}
.is-spinning .i{animation:u-spin .75s linear infinite}

/* Interactive client-side toast stack */
.u-toast-host{position:fixed;z-index:90;right:24px;bottom:24px;display:flex;flex-direction:column;align-items:flex-end;gap:8px;pointer-events:none}
.u-toast{pointer-events:auto;display:flex;align-items:center;gap:10px;max-width:min(420px,calc(100vw - 32px));padding:10px 14px 10px 12px;border-radius:14px;background:var(--surface);color:var(--fg);box-shadow:var(--shadow-lg);font-size:13.5px;font-weight:500;line-height:20px;animation:toast-in .24s var(--ease-out) both}
.u-toast.is-leaving{animation:toast-out .18s ease-out forwards}
.u-toast-dot{flex:none;width:18px;height:18px;border-radius:50%;background:var(--fg);color:var(--surface);display:grid;place-items:center}
.u-toast-dot svg{width:11px;height:11px}
.u-toast.is-success .u-toast-dot{background:var(--success);color:#fff}
.u-toast.is-error{background:var(--danger-soft);color:var(--danger-text);box-shadow:0 0 0 1px color-mix(in oklab,var(--danger) 28%,transparent),0 12px 28px -10px rgb(23 22 28/.18)}
.u-toast.is-error .u-toast-dot{background:var(--danger);color:#fff}
.u-toast-action{height:26px;padding:0 10px;border-radius:999px;background:var(--default);color:var(--fg);font-size:12.5px;font-weight:500;margin-left:2px;transition:background-color .14s ease-out,transform .15s var(--ease-out)}
.u-toast-action:hover{background:var(--default-hover)}
.u-toast-action:active{transform:scale(.96)}
@media (max-width:640px){.u-toast-host{left:16px;right:16px;bottom:16px;align-items:stretch}.u-toast{max-width:none}}

/* Linear-style Command Palette (Cmd/Ctrl+K) & Keyboard Shortcuts (?) */
.u-cmd-backdrop{position:fixed;inset:0;z-index:110;display:flex;align-items:flex-start;justify-content:center;padding:min(14vh,120px) 16px 24px;background:rgb(8 8 11/.34);-webkit-backdrop-filter:blur(4px);backdrop-filter:blur(4px);opacity:0;transition:opacity .15s var(--ease-out)}
.u-cmd-backdrop.is-open{opacity:1}
.u-cmd-dialog{width:min(580px,100%);max-height:min(70vh,520px);display:flex;flex-direction:column;border-radius:16px;background:var(--surface);color:var(--fg);box-shadow:var(--shadow-lg),0 24px 60px -18px rgb(8 8 11/.32);overflow:hidden;transform:scale(.97) translateY(-6px);opacity:0;transition:transform .16s var(--ease-out),opacity .14s var(--ease-out)}
.u-cmd-backdrop.is-open .u-cmd-dialog{transform:none;opacity:1}
.u-cmd-head{display:flex;align-items:center;gap:10px;padding:12px 14px;border-bottom:1px solid var(--separator)}
.u-cmd-head .i{width:18px;height:18px;color:var(--muted);flex:none}
.u-cmd-input{flex:1;min-width:0;border:0;background:transparent;color:var(--fg);font:inherit;font-size:15px;line-height:24px;height:28px;padding:0;box-shadow:none;outline:none}
.u-cmd-input:focus{box-shadow:none}
.u-cmd-esc{display:inline-flex;align-items:center;height:22px;padding:0 6px;border-radius:6px;background:var(--surface-2);color:var(--muted);font-size:11px;font-weight:500;box-shadow:inset 0 0 0 1px var(--border)}
.u-cmd-list{overflow-y:auto;padding:6px;flex:1;min-height:0;overscroll-behavior:contain}
.u-cmd-group{padding:8px 10px 4px;font-size:11.5px;font-weight:500;color:var(--muted)}
.u-cmd-item{display:flex;align-items:center;gap:10px;width:100%;height:38px;padding:0 10px;border:0;border-radius:10px;background:transparent;color:var(--fg);font:inherit;font-size:13.5px;font-weight:400;text-align:left;cursor:pointer;justify-content:flex-start;transition:background-color .08s ease-out}
.u-cmd-item:active{transform:scale(.99)}
.u-cmd-item .i{width:16px;height:16px;color:var(--muted);flex:none}
.u-cmd-item .u-cmd-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.u-cmd-item .u-cmd-meta{font-size:12px;color:var(--muted);white-space:nowrap;flex:none}
.u-cmd-item .u-cmd-keys{display:inline-flex;gap:3px;flex:none}
.u-cmd-item kbd{display:inline-flex;align-items:center;justify-content:center;min-width:20px;height:20px;padding:0 5px;border-radius:6px;background:var(--surface-2);color:var(--muted);font-family:inherit;font-size:11px;font-weight:500;box-shadow:inset 0 0 0 1px var(--border)}
.u-cmd-item[aria-selected=true],.u-cmd-item:hover{background:var(--default)}
.u-cmd-item[aria-selected=true] .i{color:var(--fg)}
.u-cmd-empty{padding:28px 12px;text-align:center;color:var(--muted);font-size:13.5px}
.u-cmd-foot{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 14px;border-top:1px solid var(--separator);background:var(--surface-2);color:var(--muted);font-size:12px}
.u-cmd-foot span{display:inline-flex;align-items:center;gap:6px}
.u-cmd-foot kbd{display:inline-flex;align-items:center;justify-content:center;height:18px;padding:0 5px;border-radius:5px;background:var(--surface);color:var(--fg-2);font-family:inherit;font-size:10.5px;box-shadow:inset 0 0 0 1px var(--border)}
.u-kbd-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:16px;padding:16px}
.u-kbd-col h3{font-size:12.5px;font-weight:600;color:var(--muted);margin:0 0 8px}
.u-kbd-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:5px 0;font-size:13px}
.u-kbd-row kbd{display:inline-flex;align-items:center;justify-content:center;min-width:20px;height:20px;padding:0 5px;border-radius:6px;background:var(--surface-2);color:var(--fg-2);font-family:inherit;font-size:11px;box-shadow:inset 0 0 0 1px var(--border)}

/* --- Pearl & Ink Toggle Switch (shared by Notifications & Settings) --- */
.toggle,.switch{appearance:none;flex:none;position:relative;width:40px;height:24px;margin:0;padding:0;border:0;border-radius:999px;background:var(--default);box-shadow:inset 0 0 0 1.5px var(--faint);cursor:pointer;transition:background-color .15s ease-out,box-shadow .15s ease-out}
.toggle span,.switch::after{content:"";position:absolute;top:3px;left:3px;width:18px;height:18px;border-radius:50%;background:var(--faint);transform:scale(.667);transition:transform .22s var(--ease-out),background-color .15s ease}
.toggle[aria-checked=true],.switch:checked{background:var(--fg);box-shadow:none}
.toggle[aria-checked=true] span,.switch:checked::after{transform:translateX(16px);background:var(--surface)}
.toggle:active span,.switch:active::after{transform:scale(.6)}
.toggle[aria-checked=true]:active span,.switch:checked:active::after{transform:translateX(16px) scale(.92)}
.toggle:focus-visible,.switch:focus-visible{outline:2px solid var(--fg);outline-offset:2px}

/* --- shared panel pieces (from panel-kit.ts) --- */
.ask{position:relative;min-width:0;max-width:100%}
.ask>summary{display:flex;align-items:center;gap:7px;max-width:100%;height:32px;padding:0 13px 0 11px;border-radius:999px;background:var(--surface);box-shadow:var(--shadow);color:var(--fg);font-size:13px;transition:background-color .14s ease-out}
.ask>summary::before{content:none}
.ask>summary .i{flex:none;width:14px;height:14px;color:var(--muted)}
.ask>summary:hover,.ask[open]>summary{background:var(--default)}
.ask-menu{position:absolute;z-index:20;top:calc(100% + 6px);left:0;transform-origin:top left;display:flex;flex-direction:column;min-width:200px;padding:4px;border-radius:12px;background:var(--surface);box-shadow:var(--shadow-lg)}
.ask-menu a,.ask-menu button{display:flex;align-items:center;justify-content:flex-start;gap:10px;width:100%;box-shadow:none;height:34px;padding:0 10px;border:0;border-radius:8px;background:none;color:var(--fg);font:inherit;font-size:13px;text-align:left;text-decoration:none;cursor:pointer}
.ask-menu a:hover,.ask-menu button:hover{background:var(--default)}
.ask-menu .i{flex:none;width:16px;height:16px;color:var(--muted)}
.empty .ask{margin-top:4px}
.empty .ask-menu{left:50%;translate:-50% 0}
details.ask[open]>.ask-menu{animation:menu-in .16s var(--ease-out)}
.empty .ask-menu{transform-origin:top center}
@keyframes menu-in{from{opacity:0;transform:scale(.97) translateY(-2px)}}
.setup .card-head{align-items:center}
.setup .progress{width:160px;flex:none}
.setup-steps{list-style:none;margin:0;padding:12px 16px 16px;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(170px,100%),1fr));gap:12px}
.setup-steps li{display:flex;gap:12px;padding:14px;border-radius:12px;background:var(--surface-2)}
.setup-steps h3{font-size:14px;font-weight:600}
.setup-steps p{margin:2px 0 10px;color:var(--muted);font-size:13px}
.setup-steps li.done{background:transparent;box-shadow:inset 0 0 0 1px var(--separator)}
.setup-steps li.done p{margin-bottom:0}
.setup-steps li.done h3{color:var(--muted)}
@media (max-width:640px){.setup-steps li.done{display:none}}
.setup-num{flex:none;display:grid;place-items:center;width:24px;height:24px;border-radius:999px;background:var(--surface);box-shadow:var(--shadow);font-size:12px;font-weight:600;font-variant-numeric:tabular-nums;color:var(--muted)}
.setup-num .i{width:14px;height:14px}
.done .setup-num{background:var(--success-soft);color:var(--success-text);box-shadow:none}
.setup-steps .more{padding:0 10px 0 0;height:24px}
.setup-steps .more:hover{background:none;color:var(--fg)}
.agenda{display:flex;flex-direction:column}
.day{display:grid;grid-template-columns:56px minmax(0,1fr);gap:12px;padding:12px 0;border-top:1px solid var(--separator)}
.day:first-child{border-top:0;padding-top:0}
.day-label{display:flex;flex-direction:column;align-items:center;justify-content:center;align-self:start;width:48px;height:52px;border-radius:12px;background:var(--surface-2);line-height:1.1}
.dow{font-size:11px;font-weight:500;color:var(--muted)}
.dom{font-size:18px;font-weight:600;letter-spacing:-.02em}
.mon{display:none}
.day.today .day-label{background:var(--fg);color:var(--bg)}
.day.today .dow,.day.today .dom,.day.today .mon{color:var(--bg)}
.day .list>li{padding:8px 0}
.day .list>li:first-child{padding-top:6px}
.due-row,.term-row{display:flex;align-items:center;gap:10px;min-width:0}
.due-row a:hover{text-decoration:underline;text-underline-offset:3px}
.src-list{display:flex;gap:6px;justify-content:flex-end;flex-wrap:wrap}
.src-chip{display:inline-flex;align-items:center;gap:6px;height:22px;padding:0 8px;border-radius:999px;background:var(--surface-2);font-size:12px;font-weight:500;color:var(--fg-2)}
.src-chip .src-dot{width:6px;height:6px}
.legend{display:inline-flex;gap:14px;font-size:12px;color:var(--muted)}
.legend span{display:inline-flex;align-items:center;gap:6px}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%}
.dot.accent{background:var(--accent)}
.dot.danger{background:var(--danger)}
.chart-stats{display:flex;gap:32px;margin:0 0 16px}
.chart-stats div{display:flex;flex-wrap:wrap;align-items:center;column-gap:8px}
.chart-stats strong{font-size:20px;font-weight:600;letter-spacing:-.4px}
.chart-stats span:last-child{flex-basis:100%;font-size:12px;color:var(--muted)}
.chart{display:grid;grid-template-columns:auto minmax(0,1fr);gap:8px;flex:1;min-height:180px}
.chart-y{display:flex;flex-direction:column;justify-content:space-between;font-size:11px;color:var(--muted);text-align:right;padding-bottom:22px;margin-top:-6px}
.chart-y span{line-height:12px}
.chart-plot{position:relative;min-width:0}
.chart-grid{position:absolute;inset:0 0 22px 0;display:flex;flex-direction:column;justify-content:space-between}
.chart-grid i{display:block;height:1px;background:var(--separator)}
.chart-bars{position:absolute;inset:0;display:grid;grid-template-columns:repeat(7,1fr)}
.bar-col{display:flex;flex-direction:column;align-items:center;min-width:0}
.bar-stack{flex:1;width:min(22px,60%);display:flex;flex-direction:column;justify-content:flex-end;margin-bottom:6px;transform-origin:bottom;animation:bar-in .42s var(--ease-out) both}
.bar-ok{display:block;width:100%;min-height:0;background:color-mix(in oklab,var(--fg) 26%,transparent);transition:background-color .15s ease}
.bar-ok:first-child,.bar-err{border-radius:5px 5px 0 0}
.bar-err{display:block;width:100%;background:var(--danger)}
.bar-col.today .bar-ok,.bar-col:hover .bar-ok{background:var(--fg)}
.bar-label{height:16px;font-size:11px;color:var(--muted)}
.bar-col.today .bar-label{color:var(--fg);font-weight:600}
.clients>li{padding:10px 0}
.client-row{display:flex;align-items:center;gap:12px}
.client-info{display:flex;flex-direction:column;flex:1;min-width:0;gap:4px}
.client-top{display:flex;justify-content:space-between;gap:8px;font-size:14px}
.client-top strong{font-weight:600}
.client-sub{font-size:12px;color:var(--muted)}
.bar{display:block;height:4px;border-radius:999px;background:var(--default);overflow:hidden}
.bar>span{display:block;height:100%;background:var(--accent);border-radius:999px}
.tools .grow{display:flex;flex-direction:column;gap:6px}
.act-week{display:grid;grid-template-columns:minmax(0,3fr) minmax(0,2fr);gap:16px;margin:16px 0}
.act-week .card{height:auto;margin:0}
@media (max-width:900px){.act-week{grid-template-columns:minmax(0,1fr)}}
.ranks{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px}
.ranks li{position:relative;isolation:isolate;display:flex;align-items:center;gap:12px;height:34px;padding:0 10px;font-size:13px}
.ranks li::before{content:"";position:absolute;inset:0;z-index:-1;width:var(--fill);border-radius:8px;background:color-mix(in oklab,var(--fg) 8%,transparent);transform-origin:left;animation:rank-in .45s var(--ease-out) calc(var(--i) * 35ms) both}
.rank-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px}
.rank-calls{font-weight:500}
.rank-share{width:4ch;text-align:right;color:var(--muted);font-size:12px}
@keyframes rank-in{from{transform:scaleX(0)}}
.bar-col:nth-child(2) .bar-stack{animation-delay:30ms}.bar-col:nth-child(3) .bar-stack{animation-delay:60ms}.bar-col:nth-child(4) .bar-stack{animation-delay:90ms}
.bar-col:nth-child(5) .bar-stack{animation-delay:120ms}.bar-col:nth-child(6) .bar-stack{animation-delay:150ms}.bar-col:nth-child(7) .bar-stack{animation-delay:180ms}
@keyframes bar-in{from{transform:scaleY(0)}}
.profile>li{font-size:14px}
.brief-line{display:flex;align-items:center;gap:10px;min-width:0}
.brief-line:hover .truncate{text-decoration:underline;text-underline-offset:3px}
.truncate-cell{max-width:320px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.feed-row{display:flex;align-items:center;gap:10px;min-width:0}
.feed-text{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13.5px}
.feed-text strong{font-weight:600}
.client-stack{gap:0}
.client-stack .tile-mark{margin-right:-6px;box-shadow:0 0 0 2px var(--surface)}
.wide-cards{grid-template-columns:repeat(auto-fit,minmax(min(420px,100%),1fr))}
.address .card-body{padding-top:8px}
.works{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-top:14px}
.works-row{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap}
.client-card{display:flex;flex-direction:column}
.client-head{display:flex;align-items:center;gap:14px}
.tile-cluster{display:inline-flex;flex:none}
.tile-cluster .tile-mark{margin-right:-10px;box-shadow:0 0 0 2px var(--surface)}
.tile-cluster .tile-mark:last-child{margin-right:0}
.apps .grow{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.since{white-space:nowrap}
.feed>li{content-visibility:auto;contain-intrinsic-size:auto 56px}
.table-wrap tbody tr{content-visibility:auto;contain-intrinsic-size:auto 48px}
.is-pending{opacity:.55;pointer-events:none;transition:opacity .12s ease}
@media (max-width:640px){.chart-stats{gap:20px}.truncate-cell{max-width:160px}}

/* --- overview (scoped cleanly so other pages keep 20/28 h1) --- */
.main[data-active="/panel"] .page-head h1{font-size:24px;line-height:32px;font-weight:600;letter-spacing:-.02em}
.main[data-active="/panel"] .page-head .sub{margin-top:6px}
.asks{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0 0 24px}
.asks-label{margin-right:4px;color:var(--muted);font-size:13px}
.asks-more{margin-left:4px;color:var(--muted);font-size:13px;text-decoration:underline;text-decoration-color:var(--faint);text-underline-offset:3px}
.asks-more:hover{color:var(--fg)}
@media (max-width:640px){.asks-label{flex-basis:100%}}
.sync-stopped{display:inline-flex;align-items:center;gap:8px;height:36px;padding:0 12px;border-radius:999px;color:var(--fg);font-size:14px;font-weight:500}
.demo-pill{display:inline-flex;align-items:center;height:28px;padding:0 10px;border-radius:999px;background:var(--surface-2);color:var(--muted);font-size:12.5px;font-weight:500;align-self:center}
.sync-stopped:hover{background:var(--default)}
.sync-stopped .dot{width:7px;height:7px;border-radius:50%;background:var(--danger)}
@media (max-width:640px){.sync-stopped{flex-basis:100%;padding:0;height:28px}}
.h-overdue{text-decoration:underline;text-decoration-color:var(--danger);text-decoration-thickness:2px;text-underline-offset:6px}
.due-row .urgency{display:inline-block;width:6px;height:6px;border-radius:50%;background:var(--faint);flex:none}
.agenda li.soon .urgency{background:var(--warning)}
.agenda li.late .urgency{background:var(--danger)}
.agenda li.late .end{color:var(--danger-text)}
.agenda li.handed-in .urgency{background:var(--success)}
.agenda li.handed-in .truncate{color:var(--muted);text-decoration:line-through;text-decoration-color:var(--faint)}
.day.late .day-label{background:var(--danger-soft)}
.day.late .dow,.day.late .dom{color:var(--danger-text)}
.now-line{display:flex;align-items:center;gap:10px;margin:2px 0 10px;font-size:11.5px;font-weight:600;color:var(--fg)}
.now-line::after{content:"";flex:1;height:1px;background:var(--fg)}
.day.late+.now-line{margin-top:10px}
.unit-rows>li{padding:10px 0}
.unit-line{display:flex;align-items:center;gap:12px;min-width:0}
.unit-line .badge.course{min-width:72px;justify-content:center}
.unit-text{display:flex;flex-direction:column;min-width:0}
.unit-next{font-size:12.5px;color:var(--muted)}
.unit-line:hover .unit-text>.truncate:first-child{text-decoration:underline;text-underline-offset:3px}
.plan-meter{display:flex;align-items:center;gap:12px;margin-bottom:8px}
.plan-meter strong{font-size:20px;font-weight:600;letter-spacing:-.02em}
.plan-meter .progress{flex:1}
.plan-open{margin:0!important}
.plan-open>li{display:block;padding:0!important}
.plan-open form.overview-task{display:flex;align-items:center;gap:10px;width:100%;min-width:0;padding:7px 6px;margin:0 -6px;border-radius:10px;cursor:pointer;transition:background-color .12s ease-out}
.plan-open form.overview-task:hover{background:var(--surface-2)}
.tick-dot{width:14px;height:14px;border-radius:5px;box-shadow:inset 0 0 0 1.5px var(--faint);flex:none}
.agent-line{margin:0 0 10px;color:var(--muted)}
.agent-line strong{color:var(--fg);font-size:20px;font-weight:600;margin-right:4px}
.widget .chart{min-height:120px}
.clients-sm>li{padding:8px 0}
.clients-sm .client-row{display:flex;align-items:center;gap:10px;min-width:0}
.clients-sm .end{color:var(--muted);font-size:12.5px}

/* --- overview board (scoped to [data-board]) --- */
[data-board].board{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px;align-items:stretch;margin-bottom:16px}
.widget{margin:0;display:flex;flex-direction:column;position:relative}
.widget>.card-body{flex:1}
.widget[data-size=s]{grid-column:span 1}
.widget[data-size=m]{grid-column:span 2}
.widget[data-size=l]{grid-column:1/-1}
@media (max-width:1100px){[data-board].board{grid-template-columns:repeat(2,minmax(0,1fr))}.widget[data-size=m]{grid-column:1/-1}}
@media (max-width:640px){[data-board].board{grid-template-columns:minmax(0,1fr)}.widget[data-size]{grid-column:1/-1}}
.w-edit{display:none}
.editing .widget{cursor:grab;box-shadow:0 0 0 1.5px var(--faint)}
.editing .widget.dragging{opacity:.4}
.editing .widget.drop-before{box-shadow:-3px 0 0 0 var(--fg),0 0 0 1.5px var(--faint)}
.editing .widget.drop-after{box-shadow:3px 0 0 0 var(--fg),0 0 0 1.5px var(--faint)}
.editing .w-edit{display:flex;align-items:center;gap:6px;padding:10px 12px 0}
.editing .widget>.card-body{pointer-events:none;opacity:.55;max-height:220px;overflow:hidden}
.w-grip{color:var(--faint);display:grid;place-items:center;width:20px}
.w-sizes{display:inline-flex;gap:2px;padding:2px;border-radius:999px;background:var(--default)}
.w-sizes button{height:24px;min-width:28px;padding:0 8px;background:none;color:var(--muted)}
.w-sizes button[aria-pressed=true]{background:var(--surface);color:var(--fg);box-shadow:var(--shadow)}
.w-moves{display:inline-flex;gap:4px;margin-left:auto}
.w-edit .icon-btn{width:28px;height:28px}
.w-edit .icon-btn .i{width:14px;height:14px}
.w-edit .i.up{transform:rotate(-90deg)}.w-edit .i.down{transform:rotate(90deg)}
.board-bar{position:sticky;bottom:16px;z-index:10;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:10px 12px;border-radius:16px;background:var(--surface);box-shadow:var(--shadow-lg);animation:toast-in .2s var(--ease-out) both}
.board-tray{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.board-tray .muted{margin-right:4px}
.board-actions{display:flex;gap:8px;margin-left:auto}
@media (prefers-reduced-motion:no-preference){.widget{transition:box-shadow .15s,opacity .15s}}
${WIDGET_VT_NAMES}
html.is-board-morph::view-transition-group(*){animation-duration:.24s;animation-timing-function:cubic-bezier(.23,1,.32,1)}
html.is-board-morph::view-transition-image-pair(*){overflow:hidden;border-radius:16px}
html.is-board-morph::view-transition-old(*),html.is-board-morph::view-transition-new(*){height:100%;object-fit:none;object-position:left top}

/* --- campus pages (changes, deadlines, units, briefs, plans, search) --- */
.muted-h{color:var(--muted);font-weight:500}
.toolbar .filters a{white-space:nowrap}
.feed-day+.feed-day{margin-top:16px}
.feed-day h3{font-size:12px;font-weight:500;color:var(--muted);margin:0 0 2px}
.changes>li{align-items:flex-start;content-visibility:auto;contain-intrinsic-size:auto 72px}
.change-row{display:flex;gap:12px;align-items:flex-start;min-width:0}
.change-text{display:flex;flex-direction:column;min-width:0;gap:3px}
.change-title{display:flex;align-items:flex-start;gap:8px;min-width:0;font-size:14px;line-height:20px}
.change-title .badge{flex-shrink:0}
.change-title .truncate{white-space:normal;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow-wrap:anywhere}
.change-meta{color:var(--muted);font-size:12.5px;display:flex;align-items:center;gap:5px;flex-wrap:wrap}
.change-meta .src-dot{width:6px;height:6px}
.delta s{color:var(--faint)}
.delta strong{color:var(--fg);font-weight:500}
.tile-mark.ev{background:var(--default);color:var(--muted)}
.tile-mark.ev-deadline-changed{background:var(--warning-soft);color:var(--warning-text)}
.tile-mark.ev-grade-changed{background:var(--success-soft);color:var(--success-text)}
.tile-mark.ev-notice-posted{background:var(--opal-soft);color:var(--opal-text)}
.tile-mark.ev-item-added{background:var(--default);color:var(--fg)}
.tile-mark.ev-item-archived{background:var(--danger-soft);color:var(--danger-text)}
.u-name{display:flex;flex-direction:column;min-width:0}
.u-code{font-weight:600}
.u-title{color:var(--muted);font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:320px}
.u-src{display:flex;gap:6px;flex-wrap:wrap}
.u-next{display:flex;flex-direction:column;min-width:0;max-width:260px}
.u-next .muted{font-size:12.5px}
td .icon-btn .i{width:16px;height:16px}
tr.linked{cursor:pointer}
@media (max-width:760px){.units-table th:nth-child(2),.units-table td:nth-child(2),.units-table th:nth-child(3),.units-table td:nth-child(3),.units-table th:nth-child(4),.units-table td:nth-child(4),.units-table th:nth-child(6),.units-table td:nth-child(6){display:none}.u-title{max-width:180px}}
.unit-sources-row{display:flex;gap:8px;flex-wrap:wrap;margin:-8px 0 16px}
.bucket-end{display:inline-flex;gap:8px;align-items:center}
.move{flex:none;margin:0}
.move select{height:28px;max-width:150px;padding:0 6px;font-size:12.5px;color:var(--muted);background:transparent;border-color:transparent}
.move select:hover,.move select:focus{color:var(--fg);border-color:var(--separator)}

/* deadlines board (scoped cleanly off [data-board]) */
.board:not([data-board]){display:grid;grid-template-columns:repeat(auto-fit,minmax(min(260px,100%),1fr));gap:16px;align-items:start}
.lane{background:var(--surface-2);border-radius:20px;padding:12px 6px 6px}
.lane-head{display:flex;align-items:center;gap:8px;padding:0 10px 10px;font-size:14px;font-weight:600}
.lane-head .count{color:var(--muted);font-weight:500;font-size:13px}
.lane-cards{display:flex;flex-direction:column;gap:6px}
.task-card{display:block;background:var(--surface);border-radius:14px;box-shadow:var(--shadow);padding:12px 14px;transition:box-shadow .15s ease-out,transform .15s var(--ease-out);content-visibility:auto;contain-intrinsic-size:auto 92px}
a.task-card:hover{box-shadow:var(--shadow-lg)}
a.task-card:active{transform:scale(.985)}
.task-top{display:flex;align-items:center;justify-content:space-between;gap:8px}
.task-when{display:inline-flex;align-items:center;gap:4px;font-size:12px;color:var(--muted);white-space:nowrap}
.task-when .i{width:13px;height:13px}
.task-title{margin:8px 0 6px;font-size:14px;font-weight:500;line-height:1.4}
.task-meta{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--muted);flex-wrap:wrap}
.lane.overdue .task-when{color:var(--danger-text)}
.lane-empty{padding:16px 10px 18px;text-align:center;font-size:13px;color:var(--muted);margin:0}

/* briefs */
.brief{padding:0;content-visibility:auto;contain-intrinsic-size:auto 120px;transition:background-color .18s var(--ease-out),box-shadow .18s var(--ease-out),opacity .18s ease-out}
.brief details>summary{list-style:none;display:block;cursor:pointer;max-width:none;color:inherit;font-size:inherit}
.brief details>summary::before{display:none}
.brief-head{padding:16px}
.brief-title{display:flex;flex-direction:column;gap:6px}
.brief-title h2{font-size:16px;font-weight:600;transition:color .16s ease-out}
.brief-meta{display:flex;gap:8px;align-items:center}
.brief .card-body{border-top:1px solid var(--separator);margin:0 16px;padding:14px 0 16px}
.brief.is-read{background:transparent;box-shadow:inset 0 0 0 1px var(--separator)}
.brief.is-read h2{color:var(--muted);font-weight:500}
.brief-actions{display:flex;justify-content:flex-end;align-items:center;gap:10px;margin-top:10px}
.brief-actions:empty{display:none}
.prose{font-size:14px;line-height:1.65;color:var(--fg)}
.prose h1,.prose h2,.prose h3,.prose h4{font-size:14px;font-weight:600;margin:16px 0 6px}
.prose p{margin:0 0 10px}
.prose ul,.prose ol{margin:0 0 10px;padding-left:20px}
.prose li{margin:3px 0}
.prose a{color:var(--fg);text-decoration:underline;text-decoration-color:var(--faint);text-underline-offset:3px}
.prose>:first-child{margin-top:0}

/* plans: Linear-grade instant checklist & springy checkmark draw */
.progress>span{transition:width .32s var(--ease-out),background-color .22s ease-out}
.plan-complete .progress>span{background:var(--success)}
.tasks{list-style:none;margin:4px 0 12px;padding:0}
.tasks li{border-top:1px solid var(--separator);border-radius:10px;transition:background-color .12s ease-out}
.tasks li:first-child{border-top:0}
.tasks li.is-kbd-focus{background:var(--surface-2)}
.tasks form{display:flex;align-items:flex-start;gap:12px;padding:10px 6px;margin:0 -6px;border-radius:10px;cursor:pointer;transition:background-color .12s ease-out}
.tasks form:hover{background:color-mix(in oklab,var(--surface-2) 80%,transparent)}
.tick{flex:none;width:20px;height:20px;padding:0;margin-top:1px;border-radius:7px;background:var(--surface);box-shadow:inset 0 0 0 1.75px color-mix(in oklab,var(--faint) 68%,var(--border));color:var(--accent-fg);transition:background-color .15s var(--ease-out),box-shadow .15s var(--ease-out),transform .16s var(--ease-spring)}
.tick.tick-sm{width:17px;height:17px;border-radius:6px;margin-top:0}
.tick:hover{background:var(--surface);box-shadow:inset 0 0 0 1.75px var(--fg)}
.tick:active{transform:scale(.88)}
.tick .i{width:13px;height:13px;opacity:0;transform:scale(.6);transition:opacity .14s var(--ease-out),transform .18s var(--ease-spring)}
.tick.tick-sm .i{width:11px;height:11px}
.tick .i path{stroke-width:2.2;stroke-dasharray:24;stroke-dashoffset:24;transition:stroke-dashoffset .2s var(--ease-out)}
.tasks li.done .tick{background:var(--accent);box-shadow:none}
.tasks li.done .tick:hover{background:color-mix(in oklab,var(--accent) 88%,var(--bg));box-shadow:none}
.tasks li.done .tick .i{opacity:1;transform:scale(1)}
.tasks li.done .tick .i path{stroke-dashoffset:0}
.tasks li.just-checked .tick{animation:u-tick-pop .24s var(--ease-spring)}
@keyframes u-tick-pop{0%{transform:scale(.88)}55%{transform:scale(1.08)}100%{transform:scale(1)}}
.task-text{font-size:14px;color:var(--fg);transition:color .16s ease-out,opacity .16s ease-out;flex:1;min-width:0}
.tasks li.done .task-text{color:var(--muted);text-decoration:line-through;text-decoration-color:var(--faint)}
.plans li{border-radius:10px;padding-left:8px;padding-right:8px;margin:0 -8px;transition:background-color .12s ease-out}
.plans li:hover{background:var(--surface-2)}
.plans li.active{background:var(--default);color:var(--accent-text)}
.plans li.active .plan-link{font-weight:600}
.plans li.active .plan-link .i{color:var(--fg)}
.plan-link{display:flex;align-items:center;gap:8px;min-width:0}
.plan-link .i{width:16px;height:16px;color:var(--muted)}
[data-plan-card] .card-head .progress{width:140px;flex:none}
@media (max-width:640px){[data-plan-card] .card-head .progress{width:100px}}

/* search */
.search-big{display:flex;align-items:center;gap:10px;padding:4px 4px 4px 14px;background:var(--surface);border-radius:999px;box-shadow:var(--shadow);margin-bottom:16px;transition:box-shadow .15s var(--ease-out)}
.search-big:focus-within{box-shadow:0 0 0 2px var(--fg)}
.search-big .i{color:var(--muted)}
.search-big input::-webkit-search-cancel-button{display:none}
.search-big input[type=search]{flex:1;border:0;background:transparent;height:40px;font:inherit;font-size:15px;color:var(--fg);outline:none;box-shadow:none;padding:0}
.results>li{align-items:flex-start;gap:12px;justify-content:flex-start;content-visibility:auto;contain-intrinsic-size:auto 72px}
.result-title{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:14px;font-weight:500}
.snippet{margin:4px 0 0;color:var(--muted);font-size:13px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.result-meta{margin:4px 0 0;color:var(--faint);font-size:12px}

/* ed thread */
.ed-post{display:flex;flex-direction:column;gap:8px}
.ed-thread-part .ed-post+.ed-post{margin-top:20px;padding-top:20px;box-shadow:0 -1px 0 var(--border)}
.ed-by{display:flex;align-items:center;flex-wrap:wrap;gap:8px;font-size:14px}
.ed-body{white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.6;color:var(--fg)}
.ed-question .ed-body{font-size:15px}
.ed-replies{list-style:none;margin:8px 0 0;padding:0 0 0 16px;display:flex;flex-direction:column;gap:14px;box-shadow:inset 2px 0 0 var(--default)}
.ed-replies .ed-body{font-size:14px;color:var(--fg-2)}
.ed-quiet{margin:4px 4px 16px}
.ed-problem{margin:0;padding:10px 12px;border-radius:10px;background:var(--danger-soft);color:var(--danger-text);font-size:14px}
.ed-problem a{color:inherit;text-decoration:underline;text-underline-offset:3px}

/* grades & bands */
.score{font-weight:600;color:var(--fg)}
.score .faint,.end .faint{font-weight:400;color:var(--faint)}
.list.grades li.unmarked .grade-text{color:var(--fg-2)}
.grade-text{display:flex;flex-direction:column;gap:2px;min-width:0}
.grade-feedback{font-size:12px;color:var(--fg-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.band{display:inline-flex;align-items:center;height:22px;padding:0 8px;border-radius:999px;font-size:12px;font-weight:600;line-height:1;white-space:nowrap;vertical-align:middle}
.band.t1{background:var(--success);color:var(--surface)}
.band.t2{background:var(--success-soft);color:var(--success-text)}
.band.t3{background:var(--default);color:var(--fg)}
.band.t4{background:var(--warning-soft);color:var(--warning-text)}
.band.t5{background:var(--danger-soft);color:var(--danger-text)}

/* memory */
.mem-layout{display:grid;grid-template-columns:minmax(0,1fr) minmax(300px,360px);gap:24px;align-items:start}
.mem-stores{display:grid;gap:24px;min-width:0}
.mem-changes{position:sticky;top:24px;max-height:calc(100vh - 48px);display:flex;flex-direction:column}
.mem-changes .card-body{overflow:auto;min-height:0}
@media (max-width:1100px){.mem-layout{grid-template-columns:1fr}.mem-changes{position:static;max-height:none}}
.mem-updated{color:var(--muted);font-size:12.5px;font-variant-numeric:tabular-nums;white-space:nowrap}
.mem-card .card-body>.notice.error{margin:0 0 12px}
.mem-list{list-style:none;margin:0 -12px;padding:0}
.mem-entry+.mem-entry{border-top:1px solid var(--separator)}
.mem-entry summary.mem-row{max-width:none;color:var(--fg);font-size:14px;gap:12px;align-items:flex-start}
.mem-entry summary.mem-row::before{content:none}
.mem-row{display:flex;align-items:flex-start;gap:12px;padding:10px 12px;border-radius:12px}
summary.mem-row{cursor:pointer;transition:background-color .15s ease}
summary.mem-row:hover{background:var(--surface-2)}
.mem-text{flex:1;min-width:0;white-space:pre-wrap;overflow-wrap:anywhere;line-height:21px}
.mem-meta{display:inline-flex;align-items:center;gap:4px;color:var(--muted);font-size:12.5px;line-height:21px;white-space:nowrap;font-variant-numeric:tabular-nums}
.mem-meta .i{width:13px;height:13px}
.mem-pen{display:inline-grid;place-items:center;width:21px;height:21px;color:var(--faint);opacity:0;transition:opacity .15s ease}
.mem-pen .i{width:15px;height:15px}
summary.mem-row:hover .mem-pen,summary.mem-row:focus-visible .mem-pen{opacity:1}
@media (hover:none){.mem-pen{opacity:1}}
.mem-entry details[open]>summary{display:none}
.mem-edit{padding:4px 0 10px}
.mem-edit textarea{width:100%;min-height:0;resize:vertical;font:inherit;line-height:21px}
.mem-edit-bar{display:flex;align-items:center;gap:8px;margin-top:8px;flex-wrap:wrap}
.mem-edit-bar .grow{flex:1}
.mem-delete{color:var(--danger-text)}
.mem-delete:hover{background:var(--danger-soft)}
.mem-add{display:flex;gap:8px;margin-top:12px}
.mem-list+.mem-add{padding-top:12px;border-top:1px solid var(--separator)}
.mem-add input{flex:1;min-width:0;height:32px}
.mem-none{margin:0}
.mem-foot{margin:12px 0 0}
.mem-feed{list-style:none;margin:0;padding:0}
.mem-change{display:grid;gap:8px;padding:14px 0;content-visibility:auto;contain-intrinsic-size:auto 72px}
.mem-change:first-child{padding-top:0}
.mem-change+.mem-change{border-top:1px solid var(--separator)}
.mem-change-head{display:flex;align-items:center;gap:10px}
.mem-change-head p{flex:1;min-width:0;margin:0;font-size:13.5px;line-height:20px}
.mem-diff{list-style:none;margin:0;padding:0 0 0 34px;display:grid;gap:4px;font-size:13.5px;line-height:20px}
.mem-diff li{display:flex;gap:8px;min-width:0}
.mem-diff li>span:last-child{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.mem-diff .sign{flex:none;width:10px;color:var(--faint);font-variant-numeric:tabular-nums}
.mem-diff .del>span:last-child{color:var(--muted);text-decoration:line-through;text-decoration-color:var(--faint)}
.mem-undo,.mem-undone,.mem-reason{margin:0 0 0 34px}
.mem-undo button{margin-left:-10px;height:28px;padding:0 10px;background:none;color:var(--muted);font-size:13px}
.mem-undo button:hover{background:var(--default);color:var(--fg)}
.mem-count{display:inline-grid;place-items:center;min-width:22px;height:20px;padding:0 6px;margin-left:6px;border-radius:999px;background:var(--surface-2);color:var(--muted);font-size:12px;font-weight:500;vertical-align:2px}
.mem-main{flex:1;min-width:0;display:grid;gap:6px}
.mem-chips{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.mem-id{font-size:11.5px;color:var(--faint);letter-spacing:.01em}
.mem-chip{display:inline-flex;align-items:center;gap:4px;height:20px;padding:0 7px;border-radius:999px;background:var(--surface-2);color:var(--muted);font-size:11.5px;line-height:20px;white-space:nowrap}
.mem-chip .i{width:12px;height:12px}
.mem-chip .faint{color:var(--separator)}
.mem-chip.warn{color:var(--danger-text);background:var(--danger-soft)}
.mem-chips .badge.course{height:20px;font-size:11.5px}
.mem-stale{display:flex;align-items:flex-start;gap:6px;color:var(--warning-text,#a15c00);font-size:12.5px;line-height:18px}
.mem-stale .i{flex:none;width:14px;height:14px;margin-top:2px}
.mem-entry.is-stale summary.mem-row{box-shadow:inset 3px 0 0 var(--warning,#f5a524)}
.mem-stale-count{color:var(--warning-text,#a15c00)}
.mem-imp{display:inline-flex;align-items:center;gap:6px}
.mem-imp select{height:28px;font-size:13px}
.mem-history{text-decoration:none}
.mem-search{display:flex;align-items:center;gap:10px;margin:0 0 20px;padding:0 12px;height:40px;border-radius:12px;background:var(--surface);box-shadow:var(--shadow);transition:box-shadow .15s var(--ease-out)}
.mem-search:focus-within{box-shadow:0 0 0 2px var(--fg)}
.mem-search .i{flex:none;width:16px;height:16px;color:var(--muted)}
.mem-search input{flex:1;min-width:0;height:38px;border:0;background:none;box-shadow:none;padding:0;font-size:14px}
.mem-search input:focus{outline:none;box-shadow:none}
.mem-results{margin:0 0 24px}
.mem-result-list{list-style:none;margin:0;padding:0}
.mem-result{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:6px 16px;padding:10px 0;align-items:center}
.mem-result+.mem-result{border-top:1px solid var(--separator)}
.mem-result-text{color:var(--fg);font-size:14px;line-height:20px}
.mem-result .mem-chips{grid-column:1}
.mem-score{grid-column:2;grid-row:1 / span 2;display:flex;align-items:center;gap:6px;font-size:13px}
.mem-bar{display:inline-block;width:36px;height:6px;border-radius:3px;background:var(--surface-2);overflow:hidden}
.mem-bar i{display:block;height:100%;background:var(--fg);border-radius:3px}
.mem-score strong{min-width:34px;text-align:right}

/* notifications */
.nt-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;align-items:start}
.nt-grid .col{display:flex;flex-direction:column;gap:16px;min-width:0}
.nt-grid .card{height:auto;margin:0}
@media (max-width:1000px){.nt-grid{grid-template-columns:minmax(0,1fr)}}
.ch .card-head.row{display:flex;justify-content:space-between;align-items:flex-start;gap:12px}
.nt-grid .dot{flex:none;width:7px;height:7px;border-radius:50%;background:var(--fg)}
.nt-grid .dot.ok{background:var(--fg)}
.nt-grid .dot.idle{background:transparent;box-shadow:inset 0 0 0 1.5px var(--faint)}
.nt-grid .dot.bad{background:var(--danger)}
.nt-grid .bind-state{display:inline-flex;align-items:center;gap:6px;font-size:13px;color:var(--fg-2);white-space:nowrap}
.nt-grid .bind-state.idle{color:var(--muted)}
.nt-grid .bind-state.bad{color:var(--danger)}
.nt-grid .hint{font-size:12.5px;color:var(--muted);margin:8px 0 0}
.nt-grid .list .purpose{display:block;color:var(--muted);font-size:12.5px}
.nt-grid .list li{gap:12px}
.ch .bind-state{white-space:nowrap;font-size:13px;display:inline-flex;align-items:center;gap:6px}
@media (max-width:600px){.ch .card-head.row{flex-direction:column;gap:6px}}
.ch-actions{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px}
.ch-actions form{margin:0}
.ch-form summary{cursor:pointer;font-size:14px;font-weight:500}
.ch-form form button[type=submit]{margin-top:14px}
.tg{display:flex;gap:12px;align-items:center;justify-content:space-between;padding:10px 0;font-size:14px;cursor:pointer;border-top:1px solid var(--separator)}
.tg:first-of-type{border-top:0;padding-top:4px}
.tg.tg-quiet{border-top:0;padding:0;justify-content:flex-start;gap:10px}
.tg .purpose,.subs .purpose{display:block;color:var(--muted);font-size:12.5px;font-weight:400;margin-top:1px}
.chips{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:6px}
.chips .chip{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 12px;border-radius:999px;background:var(--surface-2);font-size:13px;cursor:pointer;transition:background-color .14s ease-out,color .14s ease-out}
.chips .chip:has(input:checked){background:var(--fg);color:var(--surface)}
.chips .chip input{accent-color:currentColor;margin:0}
.quiet{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:14px}
.quiet select{width:auto}
.push-box{display:flex;flex-direction:column;align-items:flex-start;gap:8px}
.push-box .hint{margin:0}
#what form>button[type=submit]{margin-top:14px}

/* playbooks */
.pb-list{list-style:none;margin:0;padding:4px 20px 6px}
.pb{display:grid;grid-template-columns:minmax(0,15rem) minmax(0,1fr) 11rem;gap:8px 32px;padding:18px 0;border-top:1px solid var(--rule-2)}
.pb.head{padding:12px 0 10px;border-top:0;font-size:12.5px;color:var(--ink-3);font-weight:500}
.pb.head .pb-when{color:inherit;font-size:inherit}
.pb-name p{margin:3px 0 0;font-size:13px;color:var(--ink-3)}
.pb-does{margin:0;font-size:14.5px;color:var(--ink);max-width:62ch}
.pb-ask{display:flex;align-items:center;gap:6px;margin:8px 0 0}
.pb-quote{font-size:14.5px;color:var(--ink-2);font-style:italic}
.pb-ask button{height:26px;padding:0 8px;background:none;border:0;box-shadow:none;color:var(--ink-3)}
.pb-ask button:hover{color:var(--ink);background:var(--sel)}
.pb-foot{margin:8px 0 0;font-size:12.5px;color:var(--ink-3)}
.pb-foot code{font-size:11.5px;padding:0 4px}
.pb-when{font-size:13px;color:var(--ink-2);text-align:right;line-height:1.7}
@media (max-width:900px){.pb{grid-template-columns:minmax(0,1fr)}.pb.head{display:none}.pb-when{text-align:left}}

/* deployment */
.deploy-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;align-items:start}
.deploy-grid .col{display:flex;flex-direction:column;gap:16px;min-width:0}
.deploy-grid .card{height:auto;margin:0}
@media (max-width:1000px){.deploy-grid{grid-template-columns:minmax(0,1fr)}}
.health{height:auto;margin-bottom:16px}
.health-head{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:20px 20px 0}
.health-head h2{margin:0;font-size:18px;line-height:26px;font-weight:600;letter-spacing:-.01em}
.health-head form{margin:0}
.facts{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));margin:16px 0 0;border-top:1px solid var(--separator)}
.fact{padding:14px 20px 16px;border-left:1px solid var(--separator)}
.fact:first-child{border-left:0}
.fact dt{color:var(--muted);font-size:12.5px}
.fact dd{display:flex;align-items:center;gap:7px;margin:4px 0 0;font-size:15px;font-weight:500;font-variant-numeric:tabular-nums}
.fact dd a{font-size:12.5px;font-weight:400;color:var(--muted)}
.main[data-active="/panel/deployment"] .dot{flex:none;width:7px;height:7px;border-radius:50%;background:var(--fg)}
.main[data-active="/panel/deployment"] .dot.idle{background:transparent;box-shadow:inset 0 0 0 1.5px var(--faint)}
.main[data-active="/panel/deployment"] .dot.bad{background:var(--danger)}
.group{margin:4px 0 2px;color:var(--muted);font-size:12.5px}
.group:not(:first-child){margin-top:16px}
.binds>li{padding:10px 0}
.binds .grow{display:flex;flex-direction:column;gap:2px}
.binds code{align-self:flex-start;font-size:12px;background:none;padding:0}
.binds strong{font-weight:500}
.purpose{color:var(--muted);font-size:12.5px}
.bind-state{display:inline-flex;align-items:center;gap:7px;flex:none;font-size:13px}
.bind-state.idle{color:var(--muted)}
.bind-state.bad{color:var(--danger-text)}
.ends{display:grid;grid-template-columns:minmax(0,1fr) max-content max-content;column-gap:16px}
.ends>li{display:grid;grid-column:1/-1;grid-template-columns:subgrid;align-items:center}
.ends code.end-url{align-self:center;background:none;padding:0;font-size:12.5px;color:var(--muted)}
.end-copy{display:grid;place-items:center;width:32px;height:32px;margin:-4px -8px -4px -8px;padding:0;border:0;border-radius:10px;background:none;color:var(--muted);cursor:pointer}
.end-copy:hover{background:var(--default);color:var(--fg)}
.end-copy .i{width:16px;height:16px}
.data-export{align-self:flex-start}
.group.data-group{margin:4px 0 -4px}
.main[data-active="/panel/deployment"] .card-body .cmd{margin:0}
.email-form{display:flex;flex-direction:column}
.email-form label.field{margin-top:12px}
.email-form label.field:first-of-type{margin-top:0}
.email-form button{align-self:flex-start;margin-top:16px}
.email-on{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0}
.email-on span{display:inline-flex;align-items:center;gap:7px}
.email-change summary{color:var(--muted);font-size:13px;cursor:pointer}
.email-change[open] summary{margin-bottom:12px}
.main[data-active="/panel/deployment"] .card-body{gap:12px}
@media (max-width:760px){.facts{grid-template-columns:repeat(2,minmax(0,1fr))}.fact:nth-child(3){border-left:0}.fact:nth-child(n+3){border-top:1px solid var(--separator)}.health-head{flex-wrap:wrap}}
@media (max-width:640px){.ends{grid-template-columns:minmax(0,1fr) max-content}.ends .grow{grid-column:1/-1}.ends code.end-url{overflow-wrap:anywhere}}

/* Reduced motion overrides */
@media (prefers-reduced-motion:reduce){
  .u-enter,.u-slide-next,.u-slide-prev,.tasks li.just-checked .tick,.is-spinning .i,.u-cmd-backdrop,.u-cmd-dialog,.filters .seg-thumb,.progress>span,.tick,.tick .i,.tick .i path,.toggle span,.switch::after{animation:none!important;transition:none!important}
  .u-toast{animation:fade-in .18s ease both}
  .u-toast.is-leaving{animation:fade-out .18s ease forwards}
}
`;
