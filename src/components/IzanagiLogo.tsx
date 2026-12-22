interface IzanagiLogoProps {
  className?: string;
}

export function IzanagiLogo({className = 'h-7 w-7'}: IzanagiLogoProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 128 128"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <rect width="128" height="128" rx="28" className="fill-[#090d10] dark:fill-[#11181e]" />
      <rect x="4" y="4" width="120" height="120" rx="24" className="stroke-[#1e2933] dark:stroke-[#263541]" strokeWidth="3" />
      <path d="M26 42L64 30L102 42" stroke="#F8FAFC" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M36 52H92" stroke="#94A3B8" strokeWidth="4" strokeLinecap="round" />
      <path d="M44 52V96" stroke="#F8FAFC" strokeWidth="7" strokeLinecap="round" />
      <path d="M84 52V96" stroke="#F8FAFC" strokeWidth="7" strokeLinecap="round" />
      <path d="M64 60L75 72L64 84L53 72L64 60Z" fill="#14B8A6" />
    </svg>
  );
}
