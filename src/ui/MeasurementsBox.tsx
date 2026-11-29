import React from 'react';

interface MeasurementsBoxProps {
  label: string;
  value: string;
  editingValue: string | null;
  onChangeEditing: (val: string) => void;
  onSubmit: (val: string) => void;
  onCancelEditing: () => void;
}

export const MeasurementsBox: React.FC<MeasurementsBoxProps> = ({
  label,
  value,
  editingValue,
  onChangeEditing,
  onSubmit,
  onCancelEditing,
}) => {
  const displayVal = editingValue !== null ? editingValue : value;

  return (
    <div className="vcb-box">
      <span className="vcb-label">{label}</span>
      <input
        type="text"
        className={`vcb-input ${editingValue !== null ? 'typing' : ''}`}
        value={displayVal}
        placeholder="0.00"
        onChange={(e) => onChangeEditing(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            onSubmit(e.currentTarget.value);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            onCancelEditing();
            e.currentTarget.blur();
          }
        }}
        title="Escribe medidas directamente y pulsa Enter (ej: 3.5  ó  4, 3  ó  250cm)"
      />
    </div>
  );
};
