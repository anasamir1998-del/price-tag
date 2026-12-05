import React from 'react';
import {
  SAR_SVG_PATHS,
  SAR_VIEWBOX,
  splitSaudiRiyalTokens,
} from '../utils/saudiRiyalSymbol';

interface SaudiRiyalIconProps {
  className?: string;
  title?: string;
}

export const SaudiRiyalIcon: React.FC<SaudiRiyalIconProps> = ({
  className = 'w-[0.92em] h-[0.92em] inline-block align-[-0.12em]',
  title = 'ريال سعودي',
}) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox={SAR_VIEWBOX}
    fill="currentColor"
    className={className}
    role="img"
    aria-label={title}
  >
    {SAR_SVG_PATHS.map((d, idx) => (
      <path key={idx} d={d} />
    ))}
  </svg>
);

export function renderTextWithSaudiRiyal(text: string): React.ReactNode {
  const segments = splitSaudiRiyalTokens(text);
  if (segments.length === 0) return text;
  if (segments.length === 1 && segments[0].type === 'text') {
    return segments[0].value;
  }

  return segments.map((seg, idx) =>
    seg.type === 'sar' ? (
      <SaudiRiyalIcon
        key={`sar_${idx}`}
        className="inline-block align-[-0.12em] w-[0.92em] h-[0.92em] mx-[0.06em]"
      />
    ) : (
      <React.Fragment key={`txt_${idx}`}>{seg.value}</React.Fragment>
    )
  );
}
