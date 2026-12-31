import React from 'react';
import { PageTitle, useAuth } from '../components/ui';

// v5.13 Halaman Panduan: menampilkan manual (public/panduan-telur-erp.html) di dalam aplikasi.
// Satu sumber konten (file HTML itu) dipakai untuk in-app (iframe) dan untuk cetak/bagikan (buka di tab baru).
// User biasa → versi Praktis (toggle dikunci); SUPERADMIN → versi Lengkap (boleh ganti ke Praktis).
export default function PanduanPage() {
  const { user } = useAuth();
  const sa = !!user?.is_superadmin;
  const mode = sa ? 'lengkap' : 'praktis';
  const base = `/panduan-telur-erp.html?mode=${mode}`;
  const src = `${base}&embed=1${sa ? '' : '&lock=1'}`;
  return (
    <div>
      <PageTitle right={<a className="btn-ghost" href={base} target="_blank" rel="noreferrer" title="Buka di tab baru — bisa dicetak / disimpan PDF">↗ Buka / Cetak</a>}>Panduan</PageTitle>
      <p className="mb-2 text-sm text-slate-500">
        Panduan penggunaan aplikasi{sa ? ' — Anda SUPERADMIN, menampilkan versi lengkap (bisa diganti ke Praktis di dalam panduan).' : ' versi praktis.'} Untuk mencetak atau menyimpan sebagai PDF, klik <b>Buka / Cetak</b> lalu gunakan menu Cetak browser.
      </p>
      <iframe
        title="Panduan Telur ERP"
        src={src}
        className="h-[calc(100vh-210px)] min-h-[420px] w-full rounded border border-slate-300 bg-white dark:border-slate-700"
      />
    </div>
  );
}
