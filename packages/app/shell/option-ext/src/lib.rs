//! JUNO's own stand-in for the crate of this name: the one thing the window's libraries ask of it.

pub trait OptionExt<T> {
    /// Whether there is a value, and it is this one.
    fn contains<U: PartialEq<T>>(&self, wanted: &U) -> bool;
}

impl<T> OptionExt<T> for Option<T> {
    fn contains<U: PartialEq<T>>(&self, wanted: &U) -> bool {
        self.as_ref().is_some_and(|value| wanted == value)
    }
}
