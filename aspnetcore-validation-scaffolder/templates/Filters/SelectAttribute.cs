[AttributeUsage(AttributeTargets.Property)]
public class SelectAttribute(string parentPropertyName, string? optionLabel = null) : Attribute
{
	public string ParentPropertyName { get; } = parentPropertyName;
	public string? OptionLabel { get; } = optionLabel;
}