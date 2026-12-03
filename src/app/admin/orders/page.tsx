'use client';

import React, { useEffect, useState } from 'react';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { OrderStatusBadge } from '@/components/ui/Badge';
import { formatRupiah, formatSlotTime } from '@/lib/utils';
import {
  ClipboardList,
  Search,
  RefreshCw,
  Download,
  RotateCcw,
  AlertTriangle,
} from 'lucide-react';

export default function AdminOrdersPage() {
  const [orders, setOrders] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [actionOrderId, setActionOrderId] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  const handlePaymentAction = async (
    orderId: string,
    action: 'SYNC_GATEWAY' | 'MARK_MANUAL_REFUNDED' | 'CANCEL_AND_REFUND',
    confirmText?: string
  ) => {
    if (confirmText && !confirm(confirmText)) return;
    try {
      setActionOrderId(orderId);
      setActionMsg(null);
      const res = await fetch(`/api/admin/orders/${orderId}/payment-action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error?.message || 'Gagal menjalankan aksi rekonsiliasi pembayaran.');
      }
      if (action === 'SYNC_GATEWAY') {
        setActionMsg(
          `Sinkronisasi Xendit selesai (Status Order: ${json.data?.orderStatus || '-'}, Status Bayar: ${json.data?.paymentStatus || '-'})`
        );
      } else if (action === 'MARK_MANUAL_REFUNDED') {
        setActionMsg('Status pengembalian dana manual berhasil ditandai REFUNDED.');
      } else {
        setActionMsg('Pesanan berhasil dibatalkan & proses refund/pembatalan gateway dijalankan.');
      }
      await fetchOrders();
    } catch (err: any) {
      alert(err.message || 'Gagal menjalankan aksi pembayaran.');
    } finally {
      setActionOrderId(null);
    }
  };

  const handleExportCsv = async () => {
    try {
      setExporting(true);
      const url =
        statusFilter === 'ALL'
          ? '/api/admin/orders/export'
          : `/api/admin/orders/export?status=${encodeURIComponent(statusFilter)}`;

      const res = await fetch(url);
      if (!res.ok) {
        const errData = await res.json().catch(() => null);
        throw new Error(errData?.error?.message || 'Gagal mengunduh CSV settlement.');
      }

      const blob = await res.blob();
      const disposition = res.headers.get('Content-Disposition') || '';
      const match = disposition.match(/filename="([^"]+)"/);
      const filename = match?.[1] || 'foodqueue-settlement-admin.csv';

      const objectUrl = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objectUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(objectUrl);
    } catch (err: any) {
      alert(err.message || 'Gagal mengunduh CSV settlement.');
    } finally {
      setExporting(false);
    }
  };

  const fetchOrders = async () => {
    try {
      setLoading(true);
      const url = statusFilter === 'ALL'
        ? '/api/admin/orders?pageSize=50'
        : `/api/admin/orders?status=${statusFilter}&pageSize=50`;

      const res = await fetch(url);
      const data = await res.json();
      if (res.ok) setOrders(data.data || []);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchOrders();
  }, [statusFilter]);

  const filteredOrders = orders.filter((o) => {
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    const customerName = (o.isGuest ? o.guestName : o.user?.name) || '';
    const customerPhone = (o.isGuest ? o.guestPhone : o.user?.phone) || '';
    return (
      o.orderNumber.toLowerCase().includes(q) ||
      (o.tenant?.name && o.tenant.name.toLowerCase().includes(q)) ||
      customerName.toLowerCase().includes(q) ||
      customerPhone.toLowerCase().includes(q) ||
      o.pickupCode.toLowerCase().includes(q)
    );
  });

  return (
    <div style={{ padding: '1.75rem', maxWidth: '1400px', width: '100%', margin: '0 auto' }}>
      {/* Header */}
      <div style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '1rem',
        marginBottom: '1.5rem'
      }}>
        <div>
          <h1 style={{ fontSize: '1.5rem', fontWeight: 850, color: 'var(--color-text)', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <ClipboardList size={24} color="var(--color-primary-500)" />
            Pengawasan Pesanan Platform (Platform Orders)
          </h1>
          <p style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>
            Monitor seluruh transaksi, ketepatan waktu slot, dan alur pergerakan pesanan di kampus
          </p>
        </div>

        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <Button
            variant="primary"
            size="sm"
            onClick={handleExportCsv}
            disabled={exporting}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.4rem',
              background: 'var(--color-forest)',
            }}
          >
            <Download size={14} />
            {exporting ? 'Mengunduh...' : 'Export CSV Settlement'}
          </Button>

          <Button
            variant="outline"
            size="sm"
            onClick={fetchOrders}
            disabled={loading}
            style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}
          >
            <RefreshCw size={14} style={{ animation: loading ? 'spin 1s linear infinite' : 'none' }} />
            Segarkan
          </Button>
        </div>
      </div>

      {/* Filter Tabs & Search */}
      {actionMsg && (
        <div
          style={{
            marginBottom: '1rem',
            padding: '0.75rem 1rem',
            borderRadius: 'var(--radius-md)',
            background: '#ECFDF5',
            border: '1px solid #A7F3D0',
            color: '#065F46',
            fontSize: '0.85rem',
            fontWeight: 650,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '0.75rem',
          }}
        >
          <span>{actionMsg}</span>
          <button
            type="button"
            onClick={() => setActionMsg(null)}
            style={{ background: 'none', border: 'none', cursor: 'pointer', fontWeight: 700, color: '#065F46' }}
          >
            Tutup
          </button>
        </div>
      )}

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem', marginBottom: '1.25rem' }}>
        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
          {[
            { label: 'Semua', val: 'ALL' },
            { label: 'Menunggu Bayar', val: 'PENDING_PAYMENT' },
            { label: 'Dibayar', val: 'PAID' },
            { label: 'Dimasak', val: 'PREPARING' },
            { label: 'Siap Ambil', val: 'READY_FOR_PICKUP' },
            { label: 'Selesai', val: 'COMPLETED' },
            { label: 'Batal', val: 'CANCELLED' },
            { label: 'Ditolak', val: 'REJECTED' },
            { label: 'Refund', val: 'REFUNDED' },
          ].map((tab) => (
            <button
              key={tab.val}
              onClick={() => setStatusFilter(tab.val)}
              style={{
                padding: '0.45rem 0.85rem',
                borderRadius: 'var(--radius-md)',
                fontSize: '0.85rem',
                fontWeight: statusFilter === tab.val ? 750 : 500,
                border: statusFilter === tab.val ? '1px solid var(--color-primary-500)' : '1px solid var(--color-border)',
                background: statusFilter === tab.val ? 'var(--color-primary-500)' : '#FFFFFF',
                color: statusFilter === tab.val ? '#FFFFFF' : 'var(--color-text)',
                cursor: 'pointer',
                transition: 'all 0.15s ease'
              }}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div style={{ position: 'relative', minWidth: '260px' }}>
          <Search size={16} color="var(--color-text-muted)" style={{ position: 'absolute', left: '0.75rem', top: '50%', transform: 'translateY(-50%)' }} />
          <input
            type="text"
            placeholder="Cari order / tenant / pembeli..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            style={{
              width: '100%',
              padding: '0.5rem 0.75rem 0.5rem 2.25rem',
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--color-border)',
              fontSize: '0.85rem',
              outline: 'none'
            }}
          />
        </div>
      </div>

      {/* Orders Table */}
      <Card style={{ padding: 0, overflow: 'hidden' }}>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.875rem' }}>
            <thead>
              <tr style={{ background: 'var(--color-surface-hover)', borderBottom: '1px solid var(--color-border)', textAlign: 'left', color: 'var(--color-text-muted)', fontSize: '0.75rem', textTransform: 'uppercase' }}>
                <th style={{ padding: '0.75rem 1rem' }}>No. Order</th>
                <th style={{ padding: '0.75rem 1rem' }}>Stand Tenant</th>
                <th style={{ padding: '0.75rem 1rem' }}>Pelanggan</th>
                <th style={{ padding: '0.75rem 1rem' }}>Slot Pickup</th>
                <th style={{ padding: '0.75rem 1rem' }}>Menu</th>
                <th style={{ padding: '0.75rem 1rem' }}>Total & Pembayaran</th>
                <th style={{ padding: '0.75rem 1rem' }}>Status</th>
                <th style={{ padding: '0.75rem 1rem' }}>Rekonsiliasi</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={8} style={{ textAlign: 'center', padding: '3rem', color: 'var(--color-text-muted)' }}>
                    Memuat data transaksi...
                  </td>
                </tr>
              ) : filteredOrders.length === 0 ? (
                <tr>
                  <td colSpan={8} style={{ textAlign: 'center', padding: '3rem', color: 'var(--color-text-muted)' }}>
                    Tidak ada pesanan yang sesuai filter saat ini.
                  </td>
                </tr>
              ) : (
                filteredOrders.map((ord) => {
                  const slotStr = ord.pickupSlot
                    ? `${formatSlotTime(ord.pickupSlot.startAt)} - ${formatSlotTime(ord.pickupSlot.endAt)}`
                    : '-';
                  const needsManualRefund =
                    ord.payment?.status === 'PAID' &&
                    ['CANCELLED', 'REJECTED'].includes(ord.status);
                  const hasAnomalyAttempt = Boolean(
                    ord.payment?.attempts?.some((a: any) =>
                      /MANUAL_REQUIRED|LATE_PAYMENT_AFTER_CANCEL|ANOMALY/i.test(a.message || '')
                    )
                  );
                  const canSyncXendit =
                    ord.status === 'PENDING_PAYMENT' &&
                    ord.payment?.provider === 'XENDIT' &&
                    Boolean(ord.payment?.transactionReference);
                  const isBusy = actionOrderId === ord.id;

                  return (
                    <tr key={ord.id} style={{ borderBottom: '1px solid var(--color-border)' }}>
                      <td style={{ padding: '0.85rem 1rem', fontWeight: 800 }}>
                        {ord.orderNumber}
                        <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                          Kode: <strong style={{ color: 'var(--color-forest)' }}>{ord.pickupCode}</strong>
                        </div>
                      </td>
                      <td style={{ padding: '0.85rem 1rem', fontWeight: 700 }}>
                        {ord.tenant?.name || '-'}
                      </td>
                      <td style={{ padding: '0.85rem 1rem' }}>
                        <div style={{ fontWeight: 650 }}>
                          {ord.isGuest ? ord.guestName || 'Pelanggan Tamu' : ord.user?.name || '-'}
                        </div>
                        <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                          {ord.isGuest ? (
                            <span style={{ color: 'var(--color-forest)', fontWeight: 600 }}>
                              Tamu · {ord.guestPhone || '-'}
                            </span>
                          ) : (
                            ord.user?.email || '-'
                          )}
                        </div>
                      </td>
                      <td style={{ padding: '0.85rem 1rem' }}>
                        <span style={{
                          background: '#ECFDF5',
                          color: 'var(--color-forest)',
                          fontWeight: 750,
                          fontSize: '0.8rem',
                          padding: '0.2rem 0.5rem',
                          borderRadius: 'var(--radius-sm)'
                        }}>
                          {slotStr}
                        </span>
                      </td>
                      <td style={{ padding: '0.85rem 1rem', maxWidth: '220px' }}>
                        <div style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {ord.items?.map((i: any) => `${i.quantity}x ${i.menuNameSnapshot}`).join(', ')}
                        </div>
                      </td>
                      <td style={{ padding: '0.85rem 1rem' }}>
                        <div style={{ fontFamily: 'monospace', fontWeight: 750 }}>
                          {formatRupiah(ord.total)}
                        </div>
                        <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', marginTop: '0.15rem' }}>
                          {ord.payment ? (
                            <>
                              <span>{ord.payment.channelCode || ord.payment.method || ord.payment.provider}</span>
                              {' · '}
                              <strong
                                style={{
                                  color:
                                    ord.payment.status === 'PAID'
                                      ? 'var(--color-forest)'
                                      : ord.payment.status === 'REFUNDED'
                                        ? '#2563EB'
                                        : ord.payment.status === 'FAILED' || ord.payment.status === 'EXPIRED'
                                          ? '#DC2626'
                                          : '#B45309',
                                }}
                              >
                                {ord.payment.status}
                              </strong>
                            </>
                          ) : (
                            'Belum ada record'
                          )}
                        </div>
                        {(needsManualRefund || hasAnomalyAttempt) && ord.payment?.status !== 'REFUNDED' && (
                          <div
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '0.25rem',
                              marginTop: '0.25rem',
                              fontSize: '0.7rem',
                              fontWeight: 750,
                              color: '#B45309',
                              background: '#FEF3C7',
                              padding: '0.12rem 0.4rem',
                              borderRadius: 'var(--radius-sm)',
                            }}
                          >
                            <AlertTriangle size={11} /> Perlu Refund/Cek
                          </div>
                        )}
                      </td>
                      <td style={{ padding: '0.85rem 1rem' }}>
                        <OrderStatusBadge status={ord.status} />
                      </td>
                      <td style={{ padding: '0.85rem 1rem' }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', alignItems: 'flex-start' }}>
                          {canSyncXendit && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handlePaymentAction(ord.id, 'SYNC_GATEWAY')}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '0.25rem',
                                padding: '0.28rem 0.55rem',
                                borderRadius: 'var(--radius-sm)',
                                border: '1px solid #BFDBFE',
                                background: '#EFF6FF',
                                color: '#1D4ED8',
                                fontSize: '0.72rem',
                                fontWeight: 700,
                                cursor: isBusy ? 'wait' : 'pointer',
                              }}
                            >
                              <RefreshCw size={12} /> Sync Xendit
                            </button>
                          )}

                          {needsManualRefund && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                handlePaymentAction(
                                  ord.id,
                                  'MARK_MANUAL_REFUNDED',
                                  `Konfirmasi bahwa dana pesanan #${ord.orderNumber} (${formatRupiah(ord.total)}) sudah ditransfer/dikembalikan secara manual ke pembeli?`
                                )
                              }
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '0.25rem',
                                padding: '0.28rem 0.55rem',
                                borderRadius: 'var(--radius-sm)',
                                border: '1px solid #A7F3D0',
                                background: '#ECFDF5',
                                color: '#065F46',
                                fontSize: '0.72rem',
                                fontWeight: 700,
                                cursor: isBusy ? 'wait' : 'pointer',
                              }}
                            >
                              <RotateCcw size={12} /> Tandai Refunded
                            </button>
                          )}

                          {['PENDING_PAYMENT', 'PAID'].includes(ord.status) && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                handlePaymentAction(
                                  ord.id,
                                  'CANCEL_AND_REFUND',
                                  `Batalkan pesanan #${ord.orderNumber}? Jika sudah dibayar, sistem akan menjalankan refund ke gateway.`
                                )
                              }
                              style={{
                                padding: '0.25rem 0.55rem',
                                borderRadius: 'var(--radius-sm)',
                                border: '1px solid #FECACA',
                                background: '#FEF2F2',
                                color: '#DC2626',
                                fontSize: '0.72rem',
                                fontWeight: 700,
                                cursor: isBusy ? 'wait' : 'pointer',
                              }}
                            >
                              Batalkan
                            </button>
                          )}

                          {!canSyncXendit && !needsManualRefund && !['PENDING_PAYMENT', 'PAID'].includes(ord.status) && (
                            <span style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)' }}>—</span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
