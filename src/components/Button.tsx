import type { ButtonHTMLAttributes } from 'react'
import { Icon } from './Icon'

// The one button in the app. Everything else (term-act, nav-btn, obs-btn, ip-btn,
// theme-btn…) collapses into this so sizing, borders and hover are decided once.
//
//   size:    sm 24 · md 28 · lg 32 · xl 40   (icon buttons are square at that height)
//   variant: ghost   — transparent, for toolbars packed with icons
//            surface — raised light chip, the default for standalone controls
//            primary — high-contrast inverted, the commit action
//            danger  — destructive
//   active:  persistent on-state (accent tint), for toggles

export type BtnSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl'
export type BtnVariant = 'ghost' | 'surface' | 'primary' | 'danger'

const ICON_SIZE: Record<BtnSize, number> = { xs: 13, sm: 14, md: 15, lg: 16, xl: 20 }

interface Common extends ButtonHTMLAttributes<HTMLButtonElement> {
  size?: BtnSize
  variant?: BtnVariant
  active?: boolean
}

function classes(
  size: BtnSize,
  variant: BtnVariant,
  active: boolean | undefined,
  icon: boolean,
  extra?: string
): string {
  return ['btn', icon && 'btn-icon', `btn-${size}`, `btn-${variant}`, active && 'is-active', extra]
    .filter(Boolean)
    .join(' ')
}

export function IconButton({
  icon,
  iconSize,
  size = 'md',
  variant = 'ghost',
  active,
  className,
  ...rest
}: Common & { icon: string; iconSize?: number }) {
  return (
    <button className={classes(size, variant, active, true, className)} {...rest}>
      <Icon name={icon} size={iconSize ?? ICON_SIZE[size]} />
    </button>
  )
}
