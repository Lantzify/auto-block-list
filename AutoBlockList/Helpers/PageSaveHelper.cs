using Umbraco.Cms.Core.Models;
using Umbraco.Cms.Core.Services;

namespace AutoBlockList.Helpers
{
	internal static class PageSaveHelper
	{
		internal const string SaveCancelledMessage = "A save handler on the site cancelled the save.";

		/// <summary>Saves the page, and publishes it again when it was published and the setting says so. False when a handler cancelled.</summary>
		internal static bool SaveConverted(this IContentService contentService, IContent content, bool saveAndPublish)
			=> content.Published && saveAndPublish
				? contentService.SaveAndPublish(content).Success
				: contentService.Save(content).Success;
	}
}
