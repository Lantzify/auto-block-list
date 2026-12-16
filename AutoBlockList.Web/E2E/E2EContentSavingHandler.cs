using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Umbraco.Cms.Core.Events;
using Umbraco.Cms.Core.Notifications;

namespace AutoBlockList.Web.E2E
{
	/// <summary>
	/// E2E only: lets specs make a save fail inside a conversion. During a request to an AutoBlockListApi
	/// Convert route it cancels the save of an "E2E Cancel" page and throws for an "E2E Throw" page, so
	/// creating those pages in a spec is unaffected. On any other save it stores the block values of an
	/// "E2E Pretty" page indented, which the backoffice never does, so a spec can have a value that is
	/// only formatted differently from Newtonsoft's compact output, and stores the Nested Content of an
	/// "E2E Empty" page as "[]", as an import can. The backoffice stores null.
	/// </summary>
	internal class E2EContentSavingHandler : INotificationHandler<ContentSavingNotification>
	{
		private const string CancelPrefix = "E2E Cancel";
		private const string ThrowPrefix = "E2E Throw";
		private const string PrettyPrefix = "E2E Pretty";
		private const string EmptyPrefix = "E2E Empty";
		private const string ConvertRoute = "/AutoBlockListApi/Convert";

		private readonly IHttpContextAccessor _httpContextAccessor;

		public E2EContentSavingHandler(IHttpContextAccessor httpContextAccessor)
		{
			_httpContextAccessor = httpContextAccessor;
		}

		public void Handle(ContentSavingNotification notification)
		{
			var path = _httpContextAccessor.HttpContext?.Request.Path.Value;
			if (path is null || !path.Contains(ConvertRoute, StringComparison.OrdinalIgnoreCase))
			{
				IndentBlockValues(notification);
				EmptyNestedContent(notification);
				return;
			}

			foreach (var content in notification.SavedEntities)
			{
				var name = content.Name ?? string.Empty;
				if (name.StartsWith(CancelPrefix, StringComparison.Ordinal))
				{
					notification.CancelOperation(new EventMessage("E2E", "Save cancelled by the E2E handler", EventMessageType.Error));
				}
				else if (name.StartsWith(ThrowPrefix, StringComparison.Ordinal))
				{
					throw new InvalidOperationException("Save failed on purpose by the E2E handler");
				}
			}
		}

		private static void EmptyNestedContent(ContentSavingNotification notification)
		{
			foreach (var content in notification.SavedEntities.Where(x => (x.Name ?? string.Empty).StartsWith(EmptyPrefix, StringComparison.Ordinal)))
			{
				foreach (var property in content.Properties.Where(x => x.PropertyType.PropertyEditorAlias == Umbraco.Cms.Core.Constants.PropertyEditors.Aliases.NestedContent))
					content.SetValue(property.Alias, "[]");
			}
		}

		private static void IndentBlockValues(ContentSavingNotification notification)
		{
			foreach (var content in notification.SavedEntities.Where(x => (x.Name ?? string.Empty).StartsWith(PrettyPrefix, StringComparison.Ordinal)))
			{
				var blockProperties = content.Properties.Where(x => x.PropertyType.PropertyEditorAlias is Umbraco.Cms.Core.Constants.PropertyEditors.Aliases.BlockList or Umbraco.Cms.Core.Constants.PropertyEditors.Aliases.BlockGrid);
				foreach (var property in blockProperties)
				{
					foreach (var value in property.Values.ToList())
					{
						if (value.EditedValue is string json && !string.IsNullOrWhiteSpace(json))
							content.SetValue(property.Alias, JToken.Parse(json).ToString(Formatting.Indented), value.Culture, value.Segment);
					}
				}
			}
		}
	}
}
