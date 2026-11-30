import React from 'react';

interface IconProps {
  size?: number;
}

export const SearchIcon: React.FC<IconProps> = ({ size = 20 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
    <circle cx="10.5" cy="10.5" r="6" stroke="#475569" strokeWidth="1.9" fill="#E2E8F0" fillOpacity="0.45" />
    <path d="M15 15L20 20" stroke="#334155" strokeWidth="2.4" strokeLinecap="round" />
  </svg>
);

export const SelectIcon: React.FC<IconProps> = ({ size = 20 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
    <path d="M7 4L17 13.5L12.2 14.3L14.5 19.5L12.3 20.4L10 15.1L7 18.2V4Z" fill="#1E293B" />
  </svg>
);

export const EraserIcon: React.FC<IconProps> = ({ size = 20 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
    <path d="M4 15L12.5 6.5L18.5 12.5L10 21H5.5L4 19.5V15Z" fill="#F8FAFC" stroke="#1E40AF" strokeWidth="1.4" />
    <path d="M12.5 6.5L16.5 2.5L21.5 7.5L18.5 12.5L12.5 6.5Z" fill="#60A5FA" stroke="#1E40AF" strokeWidth="1.4" />
    <path d="M10 21H20" stroke="#1E40AF" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

export const LineIcon: React.FC<IconProps> = ({ size = 20 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
    <path d="M5 19L7 14L17.5 3.5L20.5 6.5L10 17L5 19Z" fill="#EF4444" stroke="#7F1D1D" strokeWidth="1.2" strokeLinejoin="round" />
    <path d="M15.5 5.5L18.5 8.5" stroke="#FECACA" strokeWidth="1.5" />
    <path d="M5 19L6.5 15.5L8.5 17.5L5 19Z" fill="#1E293B" />
  </svg>
);

export const RectangleIcon: React.FC<IconProps> = ({ size = 20 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
    <rect x="4" y="6" width="15" height="13" fill="#EFF6FF" stroke="#1D4ED8" strokeWidth="1.5" />
    <path d="M4 19L19 6" stroke="#3B82F6" strokeWidth="1.3" />
    <circle cx="19" cy="6" r="2.2" fill="#DC2626" />
  </svg>
);

export const PushPullIcon: React.FC<IconProps> = ({ size = 20 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
    <path d="M4 14L12 10L20 14L12 18L4 14Z" fill="#DBEAFE" stroke="#1D4ED8" strokeWidth="1.4" strokeLinejoin="round" />
    <path d="M4 14V18.5L12 22V18" stroke="#1D4ED8" strokeWidth="1.4" strokeLinejoin="round" />
    <path d="M20 14V18.5L12 22" stroke="#1D4ED8" strokeWidth="1.4" strokeLinejoin="round" />
    <path d="M12 13V4M12 4L8.5 7.5M12 4L15.5 7.5" stroke="#DC2626" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const MoveIcon: React.FC<IconProps> = ({ size = 20 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
    <path d="M12 3V21M3 12H21" stroke="#DC2626" strokeWidth="2" strokeLinecap="round" />
    <path d="M12 3L9.5 6H14.5L12 3Z" fill="#DC2626" />
    <path d="M12 21L9.5 18H14.5L12 21Z" fill="#DC2626" />
    <path d="M3 12L6 9.5V14.5L3 12Z" fill="#DC2626" />
    <path d="M21 12L18 9.5V14.5L21 12Z" fill="#DC2626" />
  </svg>
);

export const RotateIcon: React.FC<IconProps> = ({ size = 20 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
    <path d="M17.5 8.5A6.5 6.5 0 0 0 6.2 7.8" stroke="#DC2626" strokeWidth="2" strokeLinecap="round" />
    <path d="M18.5 4.8L18.2 9.2L13.8 8.8" fill="#DC2626" />
    <path d="M6.5 15.5A6.5 6.5 0 0 0 17.8 16.2" stroke="#DC2626" strokeWidth="2" strokeLinecap="round" />
    <path d="M5.5 19.2L5.8 14.8L10.2 15.2" fill="#DC2626" />
  </svg>
);

export const ScaleIcon: React.FC<IconProps> = ({ size = 20 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
    <rect x="4" y="4" width="16" height="16" fill="#EFF6FF" stroke="#1D4ED8" strokeWidth="1.5" />
    <rect x="4" y="12" width="8" height="8" fill="#BFDBFE" stroke="#1D4ED8" strokeWidth="1.3" />
    <path d="M12 12L18 6M18 6H14M18 6V10" stroke="#DC2626" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const PanIcon: React.FC<IconProps> = ({ size = 20 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
    <path d="M6 6H18M6 6L8.5 3.8M6 6L8.5 8.2M18 6L15.5 3.8M18 6L15.5 8.2" stroke="#DC2626" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M8.5 13V9.5A1 1 0 0 1 10.5 9.5V12.5V8.5A1 1 0 0 1 12.5 8.5V12.5V9.2A1 1 0 0 1 14.5 9.2V12.8V10.5A1 1 0 0 1 16.5 10.5V16.5C16.5 19 14.5 21 12 21C9.5 21 7.8 19.3 7.2 17L6 13.5A1 1 0 0 1 7.8 12.6L8.5 13Z" fill="#F8FAFC" stroke="#1E40AF" strokeWidth="1.3" strokeLinejoin="round" />
  </svg>
);

export const OrbitIcon: React.FC<IconProps> = ({ size = 20 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
    <path d="M12 3V21" stroke="#334155" strokeWidth="1.4" />
    <ellipse cx="12" cy="12" rx="8.5" ry="3.8" stroke="#DC2626" strokeWidth="1.9" />
    <path d="M4.5 13.5L3 11L6.2 11.2" fill="#DC2626" />
    <path d="M19.5 10.5L21 13L17.8 12.8" fill="#16A34A" />
  </svg>
);

export const PaintIcon: React.FC<IconProps> = ({ size = 20 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
    <path d="M7 11L13 5L19 11L13 17L7 11Z" fill="#DBEAFE" stroke="#1D4ED8" strokeWidth="1.5" strokeLinejoin="round" />
    <path d="M10 8L12 3.5" stroke="#334155" strokeWidth="1.5" strokeLinecap="round" />
    <path d="M6.5 12C5 14 4.5 16 5.5 18C6.5 19.5 8 18.5 8 16.5C8 15 7.5 13.5 6.5 12Z" fill="#3B82F6" />
  </svg>
);

export const TapeIcon: React.FC<IconProps> = ({ size = 20 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
    <circle cx="11" cy="12" r="6.5" fill="#F8FAFC" stroke="#334155" strokeWidth="1.5" />
    <circle cx="11" cy="12" r="2.8" fill="#DC2626" />
    <path d="M16.5 16.5L21 16.5M18 14.5V16.5M20 14.5V16.5" stroke="#1E293B" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

export const CircleIcon: React.FC<IconProps> = ({ size = 20 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
    <circle cx="11.5" cy="12.5" r="7.2" fill="#EFF6FF" stroke="#1D4ED8" strokeWidth="1.5" />
    <path d="M11.5 12.5L16.5 7.5" stroke="#2563EB" strokeWidth="1.4" />
    <circle cx="16.5" cy="7.5" r="2.1" fill="#DC2626" />
  </svg>
);

export const ZoomIcon: React.FC<IconProps> = ({ size = 20 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
    <circle cx="10.5" cy="10.5" r="5.5" fill="#EFF6FF" stroke="#334155" strokeWidth="1.7" />
    <path d="M14.8 14.8L19.5 19.5" stroke="#334155" strokeWidth="2.2" strokeLinecap="round" />
  </svg>
);

export const ProtractorIcon: React.FC<IconProps> = ({ size = 20 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
    <path d="M4 17A8 8 0 0 1 20 17H4Z" fill="#E2E8F0" stroke="#334155" strokeWidth="1.5" strokeLinejoin="round" />
    <path d="M12 17V12M8.5 17L7 13.5M15.5 17L17 13.5" stroke="#475569" strokeWidth="1.2" strokeLinecap="round" />
  </svg>
);

export const ArcIcon: React.FC<IconProps> = ({ size = 20 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
    <path d="M5 17C5 9 11 5 19 6" stroke="#1D4ED8" strokeWidth="1.8" strokeLinecap="round" />
    <circle cx="5" cy="17" r="2" fill="#DC2626" />
    <circle cx="19" cy="6" r="2" fill="#DC2626" />
  </svg>
);

export const OffsetIcon: React.FC<IconProps> = ({ size = 20 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
    <rect x="4" y="4" width="16" height="16" stroke="#1D4ED8" strokeWidth="1.5" fill="none" />
    <rect x="8" y="8" width="8" height="8" stroke="#1D4ED8" strokeWidth="1.5" fill="#DBEAFE" />
    <path d="M16 8L19 5" stroke="#DC2626" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

export const PolygonIcon: React.FC<IconProps> = ({ size = 20 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
    <polygon points="12,4 19,8 19,16 12,20 5,16 5,8" fill="#EFF6FF" stroke="#1D4ED8" strokeWidth="1.5" />
  </svg>
);

export const DimensionIcon: React.FC<IconProps> = ({ size = 20 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
    <path d="M5 16V7M19 16V7M5 10H19" stroke="#1E293B" strokeWidth="1.5" />
    <path d="M5 10L8 8.5V11.5L5 10ZM19 10L16 8.5V11.5L19 10Z" fill="#DC2626" />
  </svg>
);

export const MoreDotsIcon: React.FC<IconProps> = ({ size = 20 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
    <circle cx="6.5" cy="12" r="1.5" fill="#334155" />
    <circle cx="12" cy="12" r="1.5" fill="#334155" />
    <circle cx="17.5" cy="12" r="1.5" fill="#334155" />
  </svg>
);

export const ChamferIcon: React.FC<IconProps> = ({ size = 20 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
    <path d="M4 20V9L9 4H20V20H4Z" fill="#EFF6FF" stroke="#1D4ED8" strokeWidth="1.5" strokeLinejoin="round" />
    <path d="M4 9L9 4" stroke="#DC2626" strokeWidth="2.2" strokeLinecap="round" />
  </svg>
);

export const FilletIcon: React.FC<IconProps> = ({ size = 20 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
    <path d="M4 20V11C4 7.1 7.1 4 11 4H20V20H4Z" fill="#EFF6FF" stroke="#1D4ED8" strokeWidth="1.5" strokeLinejoin="round" />
    <path d="M4 11C4 7.1 7.1 4 11 4" stroke="#DC2626" strokeWidth="2.2" strokeLinecap="round" />
  </svg>
);

export const RevolveIcon: React.FC<IconProps> = ({ size = 20 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
    <path d="M12 2.5V21.5" stroke="#475569" strokeWidth="1.2" strokeDasharray="2 2" />
    <path d="M12 6.5H17.5V17.5H12" fill="#EFF6FF" stroke="#1D4ED8" strokeWidth="1.5" strokeLinejoin="round" />
    <path d="M8.5 19.5C5.3 17.9 4.3 13.8 6.1 10.4C6.8 9.1 7.9 7.9 9.2 7" stroke="#DC2626" strokeWidth="1.8" strokeLinecap="round" />
    <path d="M9.2 7L6.2 6.6L7.9 9.4L9.2 7Z" fill="#DC2626" />
  </svg>
);

export const CutPlaneIcon: React.FC<IconProps> = ({ size = 20 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
    <path d="M3.5 15.5L9.5 6.5L20.5 8.5L14.5 17.5L3.5 15.5Z" fill="#EFF6FF" stroke="#1D4ED8" strokeWidth="1.4" strokeLinejoin="round" />
    <path d="M2 12.5L22 10.5" stroke="#DC2626" strokeWidth="1.8" strokeLinecap="round" />
    <path d="M7.5 16.8L6.5 21.5" stroke="#475569" strokeWidth="1.3" strokeLinecap="round" strokeDasharray="2 2" />
  </svg>
);

export const JointIcon: React.FC<IconProps> = ({ size = 20 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
    <rect x="2.5" y="7" width="8" height="10" rx="0.8" fill="#EFF6FF" stroke="#1D4ED8" strokeWidth="1.4" />
    <rect x="13.5" y="7" width="8" height="10" rx="0.8" fill="#EFF6FF" stroke="#1D4ED8" strokeWidth="1.4" />
    <path d="M10.5 11H13.5V13H10.5V11Z" fill="#DC2626" />
    <circle cx="12" cy="12" r="1" fill="#DC2626" />
  </svg>
);
