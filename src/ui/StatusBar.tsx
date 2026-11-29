import React from 'react';
import { UnitType } from '../engine/types';

interface StatusBarProps {
  statusText: string;
  units: UnitType;
  onChangeUnits: (u: UnitType) => void;
  faceCount: number;
  edgeCount: number;
}

export const StatusBar: React.FC<StatusBarProps> = ({
  statusText,
  units,
  onChangeUnits,
  faceCount,
  edgeCount,
}) => {
  return (
    <div className="status-pill-bar">
      <select
        className="unit-select"
        value={units}
        onChange={(e) => onChangeUnits(e.target.value as UnitType)}
        title="Unidades de dibujo"
      >
        <option value="m">m</option>
        <option value="cm">cm</option>
        <option value="mm">mm</option>
      </select>
      <span className="status-hint">{statusText}</span>
      <span className="status-counts">
        {edgeCount} {edgeCount === 1 ? 'arista' : 'aristas'} · {faceCount}{' '}
        {faceCount === 1 ? 'cara' : 'caras'}
      </span>
    </div>
  );
};
