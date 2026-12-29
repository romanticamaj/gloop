/// Accessibility ids: `<prefix>.<screen>.<element>[.<qualifier>]`.
/// UI tests find elements by these constants only; visible text is used for assertions, never for lookup.
/// Android declares the same names with the same values in `A11yID.kt`. Add an id on both sides in one change.
public enum A11yID {
    public static let homeTitle = "\(AppNamespace.id).home.title"
    public static let homeToday = "\(AppNamespace.id).home.today"
    public static let homeDaysLeft = "\(AppNamespace.id).home.daysLeft"
    public static let homeBackend = "\(AppNamespace.id).home.backend"
}
