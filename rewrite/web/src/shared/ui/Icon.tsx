import {
  IconAddressBook,
  IconAffiliate,
  IconArchive,
  IconArchiveRestore,
  IconArrowRight,
  IconArrowsSort,
  IconBook2,
  IconBrandInstagram,
  IconBrandTelegram,
  IconBrandViber,
  IconBrandVk,
  IconBrandWhatsapp,
  IconCalendar,
  IconCheck,
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconDatabase,
  IconEye,
  IconEyeOff,
  IconHelp,
  IconHistory,
  IconHome,
  IconLink,
  IconLock,
  IconLogout,
  IconMail,
  IconMenu2,
  IconMoon,
  IconPencil,
  IconPhone,
  IconPlus,
  IconReceipt2,
  IconRefresh,
  IconSortAscending,
  IconSortDescending,
  IconSun,
  IconTrash,
  IconUser,
  IconUserCog,
  IconUsers,
  IconX,
} from "@tabler/icons-react";
import styles from "./Icon.module.css";

const icons = {
  home: IconHome,
  book: IconBook2,
  users: IconUsers,
  sun: IconSun,
  moon: IconMoon,
  arrow: IconArrowRight,
  logout: IconLogout,
  lock: IconLock,
  check: IconCheck,
  edit: IconPencil,
  archive: IconArchive,
  restore: IconArchiveRestore,
  history: IconHistory,
  plus: IconPlus,
  trash: IconTrash,
  profile: IconUser,
  staff: IconUserCog,
  phone: IconPhone,
  email: IconMail,
  mail: IconMail,
  telegram: IconBrandTelegram,
  vk: IconBrandVk,
  whatsapp: IconBrandWhatsapp,
  instagram: IconBrandInstagram,
  viber: IconBrandViber,
  link: IconLink,
  calendar: IconCalendar,
  close: IconX,
  previous: IconChevronLeft,
  next: IconChevronRight,
  chevronDown: IconChevronDown,
  database: IconDatabase,
  clientSources: IconAffiliate,
  contactKinds: IconAddressBook,
  expenseCategories: IconReceipt2,
  eye: IconEye,
  eyeOff: IconEyeOff,
  help: IconHelp,
  menu: IconMenu2,
  refresh: IconRefresh,
  sortAscending: IconSortAscending,
  sortDescending: IconSortDescending,
  sort: IconArrowsSort,
};

export type IconName = keyof typeof icons;

export function Icon({ name, size }: { name: IconName; size?: number }) {
  const Component = icons[name];
  return (
    <Component
      className={styles.icon}
      size={size ?? 20}
      style={size === undefined ? undefined : { width: size, height: size }}
      stroke={1.7}
      aria-hidden="true"
    />
  );
}
