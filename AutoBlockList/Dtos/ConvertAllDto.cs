using System.Runtime.Serialization;

namespace AutoBlockList.Dtos
{
	/// <summary>The body of Convert all: the pages are picked by the server, so only the SignalR connection comes with it.</summary>
	public class ConvertAllDto
	{
		[DataMember]
		public string? ConnectionId { get; set; }
	}
}
