using AutoBlockList.Dtos;
using AutoBlockList.Hubs;
using AutoBlockList.Constants;
using Microsoft.Extensions.Logging;

namespace AutoBlockList.Services
{
	/// <summary>A page a run converts. The runner sends <see cref="Name"/> as the title.</summary>
	internal readonly record struct ConvertPage(int Id, string Name);

	/// <summary>
	/// What a convert function gets for the page it converts. Types it converts through
	/// <see cref="ConvertOnce"/> are converted once per run, however many pages share them.
	/// </summary>
	internal sealed class ConvertRunContext
	{
		private readonly HashSet<string> _converted = new();
		private readonly ILogger? _logger;

		internal ConvertRunContext(ILogger? logger = null)
		{
			_logger = logger;
		}

		internal string? StoppedOnDocumentType { get; private set; }

		/// <summary>
		/// Runs <paramref name="convert"/> unless <paramref name="key"/> was already converted in this run.
		/// Returns false when the conversion failed or threw: the run then stops after this page, and the page's line
		/// becomes the "Document type wasn't converted" failure, whatever the function returns.
		/// </summary>
		public bool ConvertOnce(Guid key, string documentTypeName, Func<ConvertReport> convert)
			=> ConvertOnce(key.ToString(), documentTypeName, convert);

		/// <summary>As above, for a step keyed by something other than one type, such as a data type's element types.</summary>
		public bool ConvertOnce(string key, string documentTypeName, Func<ConvertReport> convert)
		{
			if (_converted.Contains(key))
				return true;

			var failed = false;
			try
			{
				failed = convert().Status == AutoBlockListConstants.Status.Failed;
			}
			catch (Exception ex)
			{
				_logger?.LogError(ex, "Failed to convert '{Step}' for document type '{DocumentType}'", key, documentTypeName);
				failed = true;
			}

			if (failed)
			{
				StoppedOnDocumentType = documentTypeName;
				return false;
			}

			_converted.Add(key);
			return true;
		}
	}

	/// <summary>The one run loop behind every convert: Nested Content and macros, selected pages or all.</summary>
	internal class ConvertRunner
	{
		private readonly ILogger<ConvertRunner> _logger;

		public ConvertRunner(ILogger<ConvertRunner> logger)
		{
			_logger = logger;
		}

		/// <summary>
		/// Converts the pages in id order and reports each over <paramref name="client"/>.
		/// <paramref name="convertPage"/> returns the page's report line. A page that throws or fails carries on.
		/// A failed <see cref="ConvertRunContext.ConvertOnce"/> stops the run after that page. Sends Done once, last.
		/// </summary>
		public void Run(IAutoBlockListHubClient client,
			IEnumerable<ConvertPage> pages,
			Func<ConvertPage, ConvertRunContext, ConvertReport> convertPage)
		{
			var ordered = pages.OrderBy(x => x.Id).ToList();
			var context = new ConvertRunContext(_logger);

			try
			{
				client.SetTotal(ordered.Count);

				var done = 0;
				foreach (var page in ordered)
				{
					client.UpdateItem(page.Name);
					client.SetTitle(page.Name);

					var line = ConvertOne(page, context, convertPage);
					line.IsItem = true;
					client.AddReport(line);
					client.SetSubTitle(++done);

					if (context.StoppedOnDocumentType != null)
						break;
				}
			}
			finally
			{
				try
				{
					client.Done();
				}
				catch (Exception ex)
				{
					_logger.LogError(ex, "Failed to send Done to the client");
				}
			}
		}

		/// <summary>The page line's text, the same for every convert.</summary>
		internal static string PageTask(string pageName) => $"Page '{pageName}'";

		private ConvertReport ConvertOne(ConvertPage page, ConvertRunContext context, Func<ConvertPage, ConvertRunContext, ConvertReport> convertPage)
		{
			ConvertReport line;
			try
			{
				line = convertPage(page, context);
			}
			catch (Exception ex)
			{
				_logger.LogError(ex, "Failed to convert page '{PageName}' with id {PageId}", page.Name, page.Id);
				line = new ConvertReport
				{
					Status = AutoBlockListConstants.Status.Failed,
					ErrorMessage = AutoBlockListConstants.CheckLogs
				};
			}

			line.Task = PageTask(page.Name);
			line.IsItem = true;

			if (context.StoppedOnDocumentType != null)
			{
				line.Status = AutoBlockListConstants.Status.Failed;
				line.ErrorMessage = $"Document type '{context.StoppedOnDocumentType}' wasn't converted. {AutoBlockListConstants.CheckLogs}";
			}

			return line;
		}
	}
}
