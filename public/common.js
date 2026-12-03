const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => Number(n).toLocaleString('vi-VN') + ' đ';
const imgUrl = (f) => '/images/' + encodeURIComponent(f);
const fmtDate = (iso) => iso.split('-').reverse().join('/');

async function api(url, opts = {}) {
  const headers = { 'Content-Type': 'application/json' };
  const token = sessionStorage.getItem('adminToken');
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(url, {
    method: opts.method || 'GET',
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new Error(data.error || 'Có lỗi xảy ra, vui lòng thử lại');
    e.status = res.status;
    throw e;
  }
  return data;
}
