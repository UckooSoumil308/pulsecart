'use strict';

// When deployed standalone on Netlify, set window.PULSECART_API_BASE to your Render URL.
const API_BASE = (window.PULSECART_API_BASE || '').replace(/\/+$/, '');

async function loadHealth() {
  const badge = document.getElementById('api-status');
  const ver = document.getElementById('app-version');
  try {
    const res = await fetch(`${API_BASE}/health`);
    const data = await res.json();
    if (res.ok && data.status === 'ok') {
      badge.textContent = `API Healthy (${data.version})`;
      badge.className = 'status-badge status-ok';
      ver.textContent = data.version || '1.0.0';
    } else {
      badge.textContent = `API Degraded (HTTP ${res.status})`;
      badge.className = 'status-badge status-down';
    }
  } catch {
    badge.textContent = API_BASE ? 'API Unreachable' : 'Static Mode (No API Configured)';
    badge.className = 'status-badge status-loading';
  }
}

async function placeOrder(productId) {
  const feedback = document.getElementById('order-feedback');
  feedback.textContent = 'Placing order...';
  try {
    const res = await fetch(`${API_BASE}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: [{ product_id: productId, quantity: 1 }] }),
    });
    const data = await res.json();
    if (!res.ok) {
      feedback.textContent = `Order failed: ${data.error || res.status}`;
      return;
    }
    feedback.textContent = `Order confirmed: ${data.id} ($${data.total_usd.toFixed(2)})`;
    await loadOrders();
  } catch {
    feedback.textContent = 'Could not reach API to place order.';
  }
}

async function loadProducts() {
  const grid = document.getElementById('products-grid');
  try {
    const res = await fetch(`${API_BASE}/api/products`);
    const data = await res.json();
    grid.innerHTML = '';
    for (const p of data.products || []) {
      const card = document.createElement('div');
      card.className = 'card';
      card.innerHTML = `
        <div>
          <h3>${p.name}</h3>
          <p class="price">$${Number(p.price_usd).toFixed(2)}</p>
          <p class="stock">${p.stock} in stock</p>
        </div>
        <button data-id="${p.id}">Order 1</button>
      `;
      card.querySelector('button').addEventListener('click', () => placeOrder(p.id));
      grid.appendChild(card);
    }
  } catch {
    grid.innerHTML = '<div class="card"><p class="stock">Demo products load when connected to PulseCart API.</p></div>';
  }
}

async function loadOrders() {
  const list = document.getElementById('orders-list');
  try {
    const res = await fetch(`${API_BASE}/api/orders`);
    const data = await res.json();
    list.innerHTML = '';
    if (!data.orders || data.orders.length === 0) {
      list.innerHTML = '<li>No orders yet. Click "Order 1" above to create one.</li>';
      return;
    }
    for (const o of data.orders) {
      const li = document.createElement('li');
      li.textContent = `${o.id} · $${Number(o.total_usd).toFixed(2)} · ${o.status} · ${o.created_at}`;
      list.appendChild(li);
    }
  } catch {
    list.innerHTML = '<li>Orders unavailable while API is disconnected.</li>';
  }
}

loadHealth();
loadProducts();
loadOrders();
