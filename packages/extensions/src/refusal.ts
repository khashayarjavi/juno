/** What JUNO does not install, or does not do with a package; its message is the reason, in plain words. */
export class PackageRefusal extends Error {
  override readonly name = "PackageRefusal";
}
