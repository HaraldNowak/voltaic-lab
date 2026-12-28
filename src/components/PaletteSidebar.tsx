import React, { useState } from 'react';
import {
  COMPONENT_CATALOG,
  COMPONENT_CATEGORIES,
} from '../engine/components';
import { ComponentType, EditorTool } from '../types/circuit';
import { SchematicSymbolBody } from './SchematicSymbol';
import {
  Hand,
  MousePointer,
  PenLine,
  Activity,
  Gauge,
  Trash2,
  Search,
  X,
} from 'lucide-react';

interface PaletteSidebarProps {
  tool: EditorTool;
  onSelectTool: (tool: EditorTool) => void;
  onClose?: () => void;
}

export const TOOL_BUTTONS: Array<{
  id: EditorTool;
  label: string;
  shortLabel: string;
  shortcut: string;
  icon: React.FC<{ className?: string }>;
}> = [
  { id: 'pan', label: 'Pan / Zoom', shortLabel: 'Pan', shortcut: 'H', icon: Hand },
  { id: 'select', label: 'Select / Move', shortLabel: 'Select', shortcut: 'V', icon: MousePointer },
  { id: 'wire', label: 'Draw Wire', shortLabel: 'Wire', shortcut: 'W', icon: PenLine },
  { id: 'probe_v', label: 'Voltage Probe', shortLabel: 'V Probe', shortcut: 'P', icon: Activity },
  { id: 'probe_i', label: 'Current Probe', shortLabel: 'I Probe', shortcut: 'I', icon: Gauge },
  { id: 'delete', label: 'Delete Item', shortLabel: 'Delete', shortcut: 'X', icon: Trash2 },
];

export const PaletteSidebar: React.FC<PaletteSidebarProps> = ({
  tool,
  onSelectTool,
  onClose,
}) => {
  const [query, setQuery] = useState('');
  const normQ = query.trim().toLowerCase();

  return (
    <aside className="w-[46vw] max-w-60 lg:w-60 h-full shrink-0 flex flex-col bg-white dark:bg-[#111622] border-r border-slate-200 dark:border-slate-800 select-none overflow-hidden">
      {/* Compact mobile/tablet header (tools live in the bottom bar below lg) */}
      <div className="lg:hidden flex items-center justify-between px-2.5 py-2 border-b border-slate-200 dark:border-slate-800">
        <div className="text-[11px] font-semibold tracking-wider uppercase text-slate-500 dark:text-slate-400 truncate">
          Components
        </div>
        {onClose && (
          <button
            onClick={onClose}
            className="p-1 rounded text-slate-500 hover:text-slate-900 dark:hover:text-white shrink-0"
            aria-label="Close Components Drawer"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Desktop Tools Section (hidden on mobile/tablet where bottom mode bar is shown) */}
      <div className="hidden lg:block p-3 border-b border-slate-200 dark:border-slate-800">
        <div className="flex items-center justify-between mb-2">
          <div className="text-[11px] font-semibold tracking-wider uppercase text-slate-500 dark:text-slate-400">
            Tools
          </div>
        </div>
        <div className="grid grid-cols-1 gap-1">
          {TOOL_BUTTONS.map((btn) => {
            const Icon = btn.icon;
            const active = tool === btn.id;
            return (
              <button
                key={btn.id}
                onClick={() => onSelectTool(btn.id)}
                className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded text-xs font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-cyan-500/15 text-cyan-600 dark:text-cyan-400'
                    : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
                }`}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{btn.label}</span>
                </span>
                <span className="font-mono text-[10px] text-slate-400 dark:text-slate-500">
                  {btn.shortcut}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Component Search */}
      <div className="px-2 sm:px-3 pt-2.5 sm:pt-3 pb-2">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter parts..."
            className="w-full pl-8 pr-2 py-1.5 text-xs bg-slate-50 dark:bg-[#0B0E14] border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-cyan-500"
          />
        </div>
      </div>

      {/* Categorized Component Library */}
      <div className="flex-1 overflow-y-auto px-2 sm:px-3 pb-4 space-y-3 sm:space-y-4">
        {COMPONENT_CATEGORIES.map((cat) => {
          const items = (Object.values(COMPONENT_CATALOG) as Array<
            (typeof COMPONENT_CATALOG)[ComponentType]
          >).filter(
            (item) =>
              item.category === cat &&
              (!normQ ||
                item.name.toLowerCase().includes(normQ) ||
                item.shortName.toLowerCase().includes(normQ) ||
                item.description.toLowerCase().includes(normQ))
          );
          if (items.length === 0) return null;

          return (
            <div key={cat}>
              <div className="text-[10px] sm:text-[11px] font-semibold tracking-wider uppercase text-slate-500 dark:text-slate-400 mb-1 sm:mb-1.5 truncate">
                {cat}
              </div>
              <div className="space-y-1">
                {items.map((item) => {
                  const active = tool === item.type;
                  return (
                    <button
                      key={item.type}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData('application/voltaic-component', item.type);
                        e.dataTransfer.effectAllowed = 'copy';
                      }}
                      onClick={() => onSelectTool(item.type)}
                      title={`${item.description} (Click to place or drag onto canvas)`}
                      className={`w-full flex items-center gap-2 sm:gap-2.5 px-1.5 sm:px-2 py-1.5 rounded text-left transition-colors ${
                        active
                          ? 'bg-cyan-500/15 text-cyan-600 dark:text-cyan-400 ring-1 ring-cyan-500/40'
                          : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800/70'
                      }`}
                    >
                      <div className="w-7 h-5 sm:w-9 sm:h-6 shrink-0 flex items-center justify-center bg-slate-50 dark:bg-[#0B0E14] rounded border border-slate-200/80 dark:border-slate-800">
                        <svg viewBox="-44 -32 88 64" className="w-6 h-4 sm:w-8 sm:h-5 overflow-visible">
                          <g className="text-slate-700 dark:text-slate-300">
                            <SchematicSymbolBody type={item.type} />
                          </g>
                        </svg>
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-medium truncate">{item.name}</div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </aside>
  );
};
