'use client';

import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import { searchCustomers } from '@/lib/customer-api';

export type PickedCustomer = { id: string; fullName: string; customerNo: string };

// Type-ahead over GET /customers (already scoped to what the user may see).
export function CustomerPicker({ value, onChange }: { value: PickedCustomer | null; onChange: (c: PickedCustomer | null) => void }) {
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);
  const results = useQuery({
    queryKey: ['customers', { q, page: 1, pageSize: 8, purpose: 'picker' }],
    queryFn: () => searchCustomers({ q, page: 1, pageSize: 8 }),
    enabled: q.length >= 2 && !value,
  });

  if (value) {
    return (
      <div className="flex items-center justify-between rounded-md border border-slate-300 bg-slate-50 px-3 py-2 text-sm">
        <span>
          <span className="font-medium text-slate-900">{value.fullName}</span> <span className="text-slate-500">· {value.customerNo}</span>
        </span>
        <button type="button" onClick={() => onChange(null)} className="text-xs text-slate-500 underline-offset-2 hover:underline">
          Değiştir
        </button>
      </div>
    );
  }
  return (
    <div className="relative">
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Müşteri adı veya numarası (en az 2 karakter)"
        aria-label="Müşteri ara"
        className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
      />
      {q.length >= 2 && results.isSuccess && (
        <ul className="absolute z-10 mt-1 max-h-60 w-full overflow-auto rounded-md border border-slate-200 bg-white text-sm shadow-lg">
          {results.data.items.length === 0 && <li className="px-3 py-2 text-slate-500">Eşleşen müşteri yok.</li>}
          {results.data.items.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                onClick={() => onChange({ id: c.id, fullName: c.fullName, customerNo: c.customerNo })}
                className="w-full px-3 py-2 text-left hover:bg-slate-50"
              >
                <span className="font-medium text-slate-900">{c.fullName}</span> <span className="text-slate-500">· {c.customerNo}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
