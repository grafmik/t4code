const SERVICE_LOGO_PREFIX = "service-logo:";

const PROVIDER_SERVICES = ["local", "openrouter", "venice"] as const;
export type ProviderService = (typeof PROVIDER_SERVICES)[number];

/**
 * T4: an OpenCode instance whose id is a model service ("venice") serves that one service, so it
 * wears the service's logo instead of OpenCode's. "local" stands for models on this machine, drawn
 * as a house. The snapshot's `iconUrl` carries the logo's name.
 */
export function serviceLogoForInstance(instanceId: string): string | undefined {
  return PROVIDER_SERVICES.some((service) => service === instanceId)
    ? `${SERVICE_LOGO_PREFIX}${instanceId}`
    : undefined;
}

export function resolveProviderService(iconUrl: string | null | undefined): ProviderService | null {
  return (
    PROVIDER_SERVICES.find((service) => iconUrl === `${SERVICE_LOGO_PREFIX}${service}`) ?? null
  );
}
