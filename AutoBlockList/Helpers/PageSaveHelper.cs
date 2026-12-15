using AutoBlockList.Constants;
using Umbraco.Cms.Core.Models;
using Umbraco.Cms.Core.Services;
using Umbraco.Extensions;

namespace AutoBlockList.Helpers
{
	internal static class PageSaveHelper
	{
		/// <summary>
		/// Saves the page, and publishes it again when it was published and the setting says so, in only the cultures that were published.
		/// A page whose mandatory language isn't published is only saved.
		/// Saved is false when nothing was written. Publish is null when the page was only saved.
		/// </summary>
		internal static (bool Saved, PublishResult? Publish) SaveConverted(this IContentService contentService, ILocalizationService localizationService, IContent content, bool saveAndPublish)
		{
			if (!content.Published || !saveAndPublish)
				return (contentService.Save(content).Success, null);

			var variesByCulture = content.ContentType.VariesByCulture();

			// Publishing without a mandatory language unpublishes the whole page and still answers success. So only save,
			// and return the result type Umbraco has for it, which the page line turns into the reason.
			if (variesByCulture && localizationService.GetAllLanguages().Any(x => x.IsMandatory && !content.PublishedCultures.Contains(x.IsoCode, StringComparer.OrdinalIgnoreCase)))
			{
				var saved = contentService.Save(content).Success;
				return (saved, saved ? new PublishResult(PublishResultType.FailedPublishMandatoryCultureMissing, null, content) : null);
			}

			// Without cultures, SaveAndPublish publishes every culture, also one that was only saved.
			var publish = variesByCulture
				? contentService.SaveAndPublish(content, content.PublishedCultures.ToArray())
				: contentService.SaveAndPublish(content);

			// A failed publish check saves the draft first. A cancelled save handler doesn't save, and a cancelled publish
			// handler saves before Umbraco 13.4 and doesn't from 13.4 on. Both cancels answer FailedPublishCancelledByEvent,
			// so tell saved from not saved by the page: saving clears its changes.
			return (publish.Success || !content.IsDirty(), publish);
		}

		/// <summary>The page line's message for what <see cref="SaveConverted"/> did: why nothing was saved, why the saved page wasn't published, or null.</summary>
		internal static string? SaveMessage((bool Saved, PublishResult? Publish) save)
		{
			var publish = save.Publish;

			if (!save.Saved)
				return publish == null ? "A save handler on the site cancelled the save."
					: publish.Result == PublishResultType.FailedPublishCancelledByEvent ? "A save or publish handler on the site cancelled the save."
					: $"Not saved ({publish.Result}). {AutoBlockListConstants.CheckLogs}";

			if (publish == null || publish.Success)
				return null;

			var reason = publish.Result switch
			{
				PublishResultType.FailedPublishPathNotPublished => "its parent page isn't published.",
				PublishResultType.FailedPublishHasExpired or PublishResultType.FailedPublishCultureHasExpired => "it has expired.",
				PublishResultType.FailedPublishAwaitingRelease or PublishResultType.FailedPublishCultureAwaitingRelease => "it's waiting for its release date.",
				PublishResultType.FailedPublishCancelledByEvent => "a publish handler on the site cancelled the publish.",
				PublishResultType.FailedPublishMandatoryCultureMissing => "a mandatory language isn't published.",
				PublishResultType.FailedPublishContentInvalid when publish.InvalidProperties?.Any() == true
					=> $"these properties aren't valid: {string.Join(", ", publish.InvalidProperties.Select(x => $"'{x.PropertyType.Name}'"))}.",
				PublishResultType.FailedPublishContentInvalid => "its content isn't valid.",
				_ => null
			};

			return reason != null
				? $"Saved, but not published: {reason}"
				: $"Saved, but not published ({publish.Result}). {AutoBlockListConstants.CheckLogs}";
		}
	}
}
