import { isOwner } from "@/lib/billing/owner";

/**
 * CONSOLE ADMIN — LA porte : seul le compte propriétaire de l'instance (CORTEX_OWNER_USER_ID,
 * sinon CORTEX_OWNER_EMAIL, cf. lib/billing/owner) y entre. Rend son id, ou null pour tout
 * autre compte — y compris le compte « owner » du mode mono-utilisateur quand aucune variable
 * de propriétaire n'est posée : la console est opt-in. La page et la route répondent alors
 * 404, comme une adresse qui n'existe pas (jamais 403 : rien à deviner).
 */
export async function adminViewer(userId: string | null | undefined): Promise<string | null> {
  if (!userId) return null;
  return (await isOwner(userId)) ? userId : null;
}
