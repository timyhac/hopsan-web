// Message log (core messages, editor warnings) with an unread-error badge.
import { h } from '../dom.js';

const isError = m => m.type === 'error' || m.type === 'fatal';

/** reveal(): bring the messages tab to the front */
export function createMessages({ box, badge, reveal }) {
  let unread = 0;
  const showBadge = () => { badge.hidden = !unread; badge.textContent = unread; };

  return {
    /** list: [{type: info|warning|error|fatal|sep, text}]; show: reveal the tab on warnings/errors */
    add(list, show = false) {
      box.append(...list.map(m => h('div', { class: 'msg ' + (m.type || 'info') },
        m.type === 'sep' || m.type === 'info' || !m.type ? m.text : `${m.type.toUpperCase()}: ${m.text}`)));
      unread += list.filter(isError).length;
      box.scrollTop = box.scrollHeight;
      showBadge();
      if (show && list.some(m => isError(m) || m.type === 'warning')) reveal();
    },
    info(text) { this.add([ { type: 'info', text } ]); },
    error(text) { this.add([ { type: 'error', text } ], true); },
    markRead() { unread = 0; showBadge(); },
  };
}
